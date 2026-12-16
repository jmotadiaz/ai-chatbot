import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Type } from "typebox";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SettingsManager,
  type Model,
  type SessionMessageEntry,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createTestWorkerContext, type TestWorkerContext } from "../../helpers/test-context";

const trace = vi.hoisted(() => ({
  events: [] as Array<{ level: string; eventName: string; payload: unknown }>,
}));

vi.mock("tracing", () => {
  const record =
    (level: string) =>
    (eventName: string, payload?: unknown): void => {
      trace.events.push({ level, eventName, payload });
    };
  return {
    isTracingEnabled: () => true,
    acquireTraceSink: async () => null,
    releaseTraceSink: async () => {},
    retainTraceSink: () => async () => {},
    getTraceLogger: () => ({
      debug: record("debug"),
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      startTimer: () => () => {},
    }),
  };
});

const { AguiEventType: EventType, AUTO_RETRY_EVENT } = await import(
  "../../../src/agui/agui-event"
);
const { convertPiMessagesToAgui, getTranscriptMessages } = await import(
  "../../../src/agui/agui-messages"
);
const { SessionEventLog } = await import("../../../src/agui/event-log");
const { reasoningMessageId } = await import("../../../src/agui/message-ids");
const { default: registerMessageIdentityExtension, MESSAGE_IDENTITY_EXTENSION_NAME } =
  await import("../../../src/extensions/message-identity/index");
const {
  createSessionManager,
  openSessionManager,
  readPersistedMessageId,
} = await import("../../../src/session/message-identity");
const { SessionRegistry } = await import("../../../src/session/session-registry");
const { startTurnCollector } = await import("../../../src/session/turn-collector");
const { TurnRunner } = await import("../../../src/session/turn-runner");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const TEST_MODEL: Model<any> = {
  id: "test-model",
  name: "Test Model",
  provider: "model-gateway",
  api: "openai-completions",
  baseUrl: "http://mock.invalid/v1",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
};

const ZERO_USAGE = {
  input: 10,
  output: 20,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 30,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

interface ScriptedTurnSpec {
  thinking?: string;
  text?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  errorMessage?: string;
}

/**
 * Build an async iterable matching Pi's `AssistantMessageEventStream` contract
 * so `pi-agent-core`'s real `streamAssistantResponse` runs unmodified: shallow
 * clones `{ ...partialMessage }` on `message_start`/`message_update`, original
 * `finalMessage` on `message_end`, and real tool execution + `appendMessage`.
 */
function createScriptedAssistantStream(spec: ScriptedTurnSpec) {
  const timestamp = Date.now();
  const baseMessage = {
    role: "assistant" as const,
    api: TEST_MODEL.api,
    provider: TEST_MODEL.provider,
    model: TEST_MODEL.id,
    usage: ZERO_USAGE,
    timestamp,
  };

  if (spec.errorMessage) {
    const partial = {
      ...baseMessage,
      content: [] as unknown[],
      stopReason: "error" as const,
      errorMessage: spec.errorMessage,
    };
    const finalMessage = { ...partial };
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: "start", partial };
        yield { type: "error", reason: "error", error: finalMessage };
      },
      result: async () => finalMessage,
    };
  }

  const content: unknown[] = [];
  const events: unknown[] = [];
  const makePartial = () => ({
    ...baseMessage,
    content: content.map((block) => ({ ...(block as Record<string, unknown>) })),
    stopReason: (spec.toolCalls && spec.toolCalls.length > 0 ? "toolUse" : "stop") as
      | "toolUse"
      | "stop",
  });

  events.push({ type: "start", partial: makePartial() });

  if (spec.thinking) {
    const idx = content.length;
    content.push({ type: "thinking", thinking: "" });
    events.push({ type: "thinking_start", contentIndex: idx, partial: makePartial() });
    (content[idx] as { thinking: string }).thinking = spec.thinking;
    events.push({
      type: "thinking_delta",
      contentIndex: idx,
      delta: spec.thinking,
      partial: makePartial(),
    });
    events.push({
      type: "thinking_end",
      contentIndex: idx,
      content: spec.thinking,
      partial: makePartial(),
    });
  }

  for (const tc of spec.toolCalls ?? []) {
    const idx = content.length;
    const argsJson = JSON.stringify(tc.arguments);
    content.push({ type: "toolCall", id: tc.id, name: tc.name, arguments: {} });
    events.push({ type: "toolcall_start", contentIndex: idx, partial: makePartial() });
    (content[idx] as { arguments: Record<string, unknown> }).arguments = tc.arguments;
    events.push({
      type: "toolcall_delta",
      contentIndex: idx,
      delta: argsJson,
      partial: makePartial(),
    });
    events.push({
      type: "toolcall_end",
      contentIndex: idx,
      toolCall: content[idx],
      partial: makePartial(),
    });
  }

  if (spec.text) {
    const idx = content.length;
    content.push({ type: "text", text: "" });
    events.push({ type: "text_start", contentIndex: idx, partial: makePartial() });
    (content[idx] as { text: string }).text = spec.text;
    events.push({
      type: "text_delta",
      contentIndex: idx,
      delta: spec.text,
      partial: makePartial(),
    });
    events.push({
      type: "text_end",
      contentIndex: idx,
      content: spec.text,
      partial: makePartial(),
    });
  }

  const finalMessage = makePartial();
  events.push({
    type: "done",
    reason: finalMessage.stopReason,
    message: finalMessage,
  });

  return {
    async *[Symbol.asyncIterator]() {
      for (const ev of events) {
        yield ev;
      }
    },
    result: async () => finalMessage,
  };
}

async function createRealModelRuntime(ctx: TestWorkerContext): Promise<ModelRuntime> {
  writeFileSync(
    ctx.authJsonPath,
    JSON.stringify({ "model-gateway": { type: "api_key", key: "test-gateway-key" } }),
    "utf8",
  );
  writeFileSync(
    ctx.modelsJsonPath,
    JSON.stringify({
      providers: {
        "model-gateway": {
          baseUrl: TEST_MODEL.baseUrl,
          api: TEST_MODEL.api,
          apiKey: "test-gateway-key",
          models: [
            {
              id: TEST_MODEL.id,
              name: TEST_MODEL.name,
              reasoning: TEST_MODEL.reasoning,
              input: TEST_MODEL.input,
              cost: TEST_MODEL.cost,
              contextWindow: TEST_MODEL.contextWindow,
              maxTokens: TEST_MODEL.maxTokens,
            },
          ],
        },
      },
    }),
    "utf8",
  );
  return ModelRuntime.create({
    authPath: ctx.authJsonPath,
    modelsPath: ctx.modelsJsonPath,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
}

async function createRealPiSession(opts: {
  ctx: TestWorkerContext;
  modelRuntime: ModelRuntime;
  sessionDir: string;
  sessionId: string;
  customTools?: ToolDefinition[];
  settingsManager?: SettingsManager;
}) {
  const manager = createSessionManager(opts.ctx.projectsRoot, opts.sessionDir, {
    id: opts.sessionId,
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd: opts.ctx.projectsRoot,
    agentDir: opts.ctx.agentDir,
    noSkills: true,
    extensionFactories: [
      {
        name: MESSAGE_IDENTITY_EXTENSION_NAME,
        factory: registerMessageIdentityExtension,
      },
    ],
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd: opts.ctx.projectsRoot,
    agentDir: opts.ctx.agentDir,
    modelRuntime: opts.modelRuntime,
    model: TEST_MODEL,
    thinkingLevel: "high",
    resourceLoader,
    sessionManager: manager,
    settingsManager:
      opts.settingsManager ??
      SettingsManager.inMemory({ retry: { enabled: false } }),
    noTools: "builtin",
    customTools: opts.customTools,
  });
  await session.bindExtensions({ mode: "rpc" });
  return { session, manager };
}

describe("TurnCollector + PiToAguiTranslator message identity round-trip (real Pi 1.10.0)", () => {
  let ctx: TestWorkerContext;
  let modelRuntime: ModelRuntime;

  beforeEach(async () => {
    trace.events.length = 0;
    ctx = createTestWorkerContext();
    modelRuntime = await createRealModelRuntime(ctx);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it("round-trips prompt, promoted followUp->steer, assistant thinking + parallel tools, and Subagent through disk with exact live ids", async () => {
    const registry = new SessionRegistry(undefined, { projectsRoot: ctx.projectsRoot });
    const runner = new TurnRunner(registry);

    // Track Subagent live events & session file so we verify child round-trip too.
    let subSessionFile: string | undefined;
    let subEventLog: InstanceType<typeof SessionEventLog> | undefined;

    let releaseParallelBarrier!: () => void;
    const parallelBarrier = new Promise<void>((resolve) => {
      releaseParallelBarrier = resolve;
    });
    let startedTools = 0;
    let allToolsStarted!: () => void;
    const toolsReady = new Promise<void>((resolve) => {
      allToolsStarted = resolve;
    });

    const parallelToolA: ToolDefinition = {
      name: "tool_a",
      label: "Tool A",
      description: "Parallel tool A",
      parameters: Type.Object({ input: Type.String() }),
      execute: async () => {
        startedTools += 1;
        if (startedTools === 2) allToolsStarted();
        await parallelBarrier;
        return { content: [{ type: "text", text: "result-a" }], details: {} };
      },
    };

    const parallelToolB: ToolDefinition = {
      name: "tool_b",
      label: "Tool B",
      description: "Parallel tool B",
      parameters: Type.Object({ input: Type.String() }),
      execute: async () => {
        startedTools += 1;
        if (startedTools === 2) allToolsStarted();
        await parallelBarrier;
        return { content: [{ type: "text", text: "result-b" }], details: {} };
      },
    };

    const subagentTool: ToolDefinition = {
      name: "run_child",
      label: "Run Child",
      description: "Run a real child Pi session with startTurnCollector",
      parameters: Type.Object({ task: Type.String() }),
      execute: async (_toolCallId, params) => {
        const subId = crypto.randomUUID();
        const subDir = path.join(ctx.sessionsDir, "subagents");
        const { session: childSession, manager: childManager } = await createRealPiSession({
          ctx,
          modelRuntime,
          sessionDir: subDir,
          sessionId: subId,
          customTools: [
            {
              name: "child_probe",
              label: "Child Probe",
              description: "Child tool",
              parameters: Type.Object({}),
              execute: async () => ({
                content: [{ type: "text", text: "child-probe-ok" }],
                details: {},
              }),
            },
          ],
        });

        let childCallCount = 0;
        (childSession.agent as unknown as { streamFunction: unknown }).streamFunction = () => {
          childCallCount += 1;
          if (childCallCount === 1) {
            return createScriptedAssistantStream({
              thinking: "child thinking",
              toolCalls: [{ id: "child-tc-1", name: "child_probe", arguments: {} }],
            });
          }
          return createScriptedAssistantStream({ text: "child finished" });
        };

        subEventLog = new SessionEventLog();
        const childEntry = {
          sessionId: subId,
          project: "p",
          parentSessionId: "parent-social-1",
          runtime: { session: childSession },
          eventLog: subEventLog,
        };
        const collector = startTurnCollector({
          entry: childEntry as never,
          runId: "sub-run-1",
          prompt: (params as { task: string }).task,
          emitMessagesSnapshot: false,
          expandPrompt: false,
          turnBaseline: null,
        });

        const outcome = await collector.finished;
        expect(outcome).toEqual({ status: "complete" });
        collector.stop();
        subSessionFile = childManager.getSessionFile();
        childSession.dispose();

        return {
          content: [{ type: "text", text: "child finished" }],
          details: { subSessionId: subId },
        };
      },
    };

    const parentId = "parent-social-1";
    const { session: parentSession, manager: parentManager } = await createRealPiSession({
      ctx,
      modelRuntime,
      sessionDir: ctx.sessionsDir,
      sessionId: parentId,
      customTools: [parallelToolA, parallelToolB, subagentTool],
    });

    let parentCallCount = 0;
    (parentSession.agent as unknown as { streamFunction: unknown }).streamFunction = () => {
      parentCallCount += 1;
      if (parentCallCount === 1) {
        return createScriptedAssistantStream({
          thinking: "planning parallel work",
          toolCalls: [
            { id: "tc-a", name: "tool_a", arguments: { input: "1" } },
            { id: "tc-b", name: "tool_b", arguments: { input: "2" } },
            { id: "tc-sub", name: "run_child", arguments: { task: "inspect sub-task" } },
          ],
        });
      }
      return createScriptedAssistantStream({
        thinking: "incorporating steered instruction",
        text: "final answer with steer",
      });
    };

    const parentEventLog = new SessionEventLog();
    registry.set(parentId, {
      sessionId: parentId,
      project: "p",
      runtime: { session: parentSession } as never,
      eventLog: parentEventLog,
    });

    // Launch turn with an ephemeral client optimistic id that the Worker must overwrite.
    const stream = await runner.sendPrompt(
      parentId,
      "initial prompt",
      [{ id: "optimistic-client-ephemeral-id", role: "user", content: "initial prompt" }],
      "run-social-1",
    );

    // Wait until parallel tools are actively running, then queue a followUp and promote to steer.
    await toolsReady;
    await runner.followUp(parentId, "promoted steer note");
    await runner.steer(parentId, "promoted steer note");
    releaseParallelBarrier();

    // Drain the stream to RUN_FINISHED.
    await new Response(stream).text();

    await vi.waitFor(() => {
      expect(parentEventLog.readAfter(0).at(-1)?.event.type).toBe(EventType.RUN_FINISHED);
    });

    const liveEvents = parentEventLog.readAfter(0).map((entry) => entry.event);

    // 1. Extract every live id emitted during the parent turn.
    const snapshot = liveEvents.find((e) => e.type === EventType.MESSAGES_SNAPSHOT) as {
      messages: Array<{ id: string; role: string }>;
    };
    expect(snapshot).toBeDefined();
    const livePromptUserId = snapshot.messages.at(-1)!.id;
    expect(livePromptUserId).toMatch(UUID_RE);
    expect(livePromptUserId).not.toBe("optimistic-client-ephemeral-id");

    const liveReasoningIds = Array.from(
      new Set(
        liveEvents
          .filter((e) => e.type === EventType.REASONING_MESSAGE_CHUNK)
          .map((e) => (e as { messageId: string }).messageId),
      ),
    );
    expect(liveReasoningIds).toHaveLength(2);

    const liveAssistant1Id = (
      liveEvents.find((e) => e.type === EventType.TOOL_CALL_START) as {
        parentMessageId: string;
      }
    ).parentMessageId;
    expect(liveAssistant1Id).toMatch(UUID_RE);
    expect(liveReasoningIds[0]).toBe(reasoningMessageId(liveAssistant1Id));

    const liveToolResultsByCallId = new Map<string, string>();
    for (const ev of liveEvents) {
      if (ev.type === EventType.TOOL_CALL_RESULT) {
        const tr = ev as { toolCallId: string; messageId: string };
        liveToolResultsByCallId.set(tr.toolCallId, tr.messageId);
        expect(tr.messageId).toMatch(UUID_RE);
      }
    }
    expect(Array.from(liveToolResultsByCallId.keys()).sort()).toEqual([
      "tc-a",
      "tc-b",
      "tc-sub",
    ]);

    const liveSteeredUserStart = liveEvents.find(
      (e) => e.type === EventType.TEXT_MESSAGE_START && (e as { role?: string }).role === "user",
    ) as { messageId: string } | undefined;
    expect(liveSteeredUserStart).toBeDefined();
    const liveSteeredUserId = liveSteeredUserStart!.messageId;
    expect(liveSteeredUserId).toMatch(UUID_RE);
    expect(liveSteeredUserId).not.toBe(livePromptUserId);

    const liveAssistant2Id = (
      liveEvents.find((e) => e.type === EventType.TEXT_MESSAGE_CHUNK) as {
        messageId: string;
      }
    ).messageId;
    expect(liveAssistant2Id).toMatch(UUID_RE);
    expect(liveAssistant2Id).not.toBe(liveAssistant1Id);
    expect(liveReasoningIds[1]).toBe(reasoningMessageId(liveAssistant2Id));

    // 2. Reopen the parent session from disk and verify 100% identity round-trip.
    const parentFile = parentManager.getSessionFile();
    expect(parentFile).toBeDefined();
    const reopenedParent = openSessionManager(parentFile!, ctx.sessionsDir);
    const parentPersistedEntries = reopenedParent
      .getBranch()
      .filter((e): e is SessionMessageEntry => e.type === "message");

    // Verify every persisted row carries the exact live id.
    const parentPersistedSummary = parentPersistedEntries.map((entry) => ({
      role: entry.message.role,
      id: readPersistedMessageId(entry),
      toolCallId:
        entry.message.role === "toolResult"
          ? (entry.message as { toolCallId?: string }).toolCallId
          : undefined,
    }));

    // Pi 1.10.0 may also persist `role: "system"` entries (F8); verify every
    // persisted entry — including `system` — got a valid UUID from the DB gate
    // without triggering any `message_id_missing_at_persist` warning.
    for (const row of parentPersistedSummary) {
      expect(row.id).toMatch(UUID_RE);
    }
    expect(
      trace.events.filter((e) => e.eventName === "session.message_id_missing_at_persist"),
    ).toEqual([]);

    const parentCoreMessages = parentPersistedSummary.filter((r) => r.role !== "system");

    expect(parentCoreMessages[0]).toEqual({
      role: "user",
      id: livePromptUserId,
      toolCallId: undefined,
    });
    expect(parentCoreMessages[1]).toEqual({
      role: "assistant",
      id: liveAssistant1Id,
      toolCallId: undefined,
    });

    const persistedToolResults = parentCoreMessages.filter((r) => r.role === "toolResult");
    expect(persistedToolResults).toHaveLength(3);
    for (const tr of persistedToolResults) {
      expect(tr.id).toBe(liveToolResultsByCallId.get(tr.toolCallId!));
    }

    const persistedSteeredUser = parentCoreMessages.find(
      (r) => r.role === "user" && r.id !== livePromptUserId,
    );
    expect(persistedSteeredUser).toEqual({
      role: "user",
      id: liveSteeredUserId,
      toolCallId: undefined,
    });

    const persistedFinalAssistant = parentCoreMessages.at(-1);
    expect(persistedFinalAssistant).toEqual({
      role: "assistant",
      id: liveAssistant2Id,
      toolCallId: undefined,
    });

    // Also verify AG-UI transcript projection from disk preserves every live id
    // (including `${assistantId}-reason` for both assistant turns).
    const reloadedParentAgui = convertPiMessagesToAgui(
      getTranscriptMessages({ messages: [], sessionManager: reopenedParent }),
    ) as Array<{ id: string; role: string; toolCallId?: string }>;
    expect(reloadedParentAgui.find((m) => m.role === "user")?.id).toBe(livePromptUserId);
    expect(
      reloadedParentAgui.filter((m) => m.role === "reasoning").map((m) => m.id),
    ).toEqual(liveReasoningIds);
    expect(
      reloadedParentAgui.filter((m) => m.role === "assistant").map((m) => m.id),
    ).toEqual([liveAssistant1Id, liveAssistant2Id]);
    expect(
      reloadedParentAgui.filter((m) => m.role === "user").map((m) => m.id),
    ).toEqual([livePromptUserId, liveSteeredUserId]);
    for (const tr of reloadedParentAgui.filter((m) => m.role === "tool")) {
      expect(tr.id).toBe(liveToolResultsByCallId.get(tr.toolCallId!));
    }

    // 3. Reopen the Subagent session from disk and verify exact live <-> disk coherence too.
    expect(subSessionFile).toBeDefined();
    expect(subEventLog).toBeDefined();
    const subLiveEvents = subEventLog!.readAfter(0).map((e) => e.event);
    const subLiveAssistant1Id = (
      subLiveEvents.find((e) => e.type === EventType.TOOL_CALL_START) as {
        parentMessageId: string;
      }
    ).parentMessageId;
    const subLiveReasoningId = (
      subLiveEvents.find((e) => e.type === EventType.REASONING_MESSAGE_CHUNK) as {
        messageId: string;
      }
    ).messageId;
    const subLiveToolResultId = (
      subLiveEvents.find((e) => e.type === EventType.TOOL_CALL_RESULT) as {
        messageId: string;
      }
    ).messageId;
    const subLiveAssistant2Id = (
      subLiveEvents.find((e) => e.type === EventType.TEXT_MESSAGE_CHUNK) as {
        messageId: string;
      }
    ).messageId;
    expect(subLiveReasoningId).toBe(reasoningMessageId(subLiveAssistant1Id));

    const reopenedSub = openSessionManager(
      subSessionFile!,
      path.join(ctx.sessionsDir, "subagents"),
    );
    const subPersisted = reopenedSub
      .getBranch()
      .filter((e): e is SessionMessageEntry => e.type === "message")
      .map((entry) => ({ role: entry.message.role, id: readPersistedMessageId(entry) }));
    const subCorePersisted = subPersisted.filter((r) => r.role !== "system");

    expect(subCorePersisted).toHaveLength(4);
    expect(subCorePersisted[0]!.role).toBe("user");
    expect(subCorePersisted[0]!.id).toMatch(UUID_RE);
    expect(subCorePersisted[1]).toEqual({ role: "assistant", id: subLiveAssistant1Id });
    expect(subCorePersisted[2]).toEqual({ role: "toolResult", id: subLiveToolResultId });
    expect(subCorePersisted[3]).toEqual({ role: "assistant", id: subLiveAssistant2Id });

    // Every single persisted id across parent + subagent is unique and non-prefixed.
    const allIds = [
      ...parentPersistedSummary.map((r) => r.id),
      ...subPersisted.map((r) => r.id),
    ];
    expect(new Set(allIds).size).toBe(allIds.length);
    for (const id of allIds) {
      expect(id).toMatch(UUID_RE);
    }

    // Post-condition emitted zero mismatches (neither error nor warn).
    const postconditionLogs = trace.events.filter(
      (e) => e.eventName === "session.turn_message_identity_mismatch",
    );
    expect(postconditionLogs).toEqual([]);

    parentSession.dispose();
  });

  it("assigns and persists two distinct messageIds across an auto_retry without UNIQUE gate collision", async () => {
    const registry = new SessionRegistry(undefined, { projectsRoot: ctx.projectsRoot });
    const runner = new TurnRunner(registry);

    const sessionId = "auto-retry-social-1";
    const { session, manager } = await createRealPiSession({
      ctx,
      modelRuntime,
      sessionDir: ctx.sessionsDir,
      sessionId,
      settingsManager: SettingsManager.inMemory({
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
      }),
    });

    let attempt = 0;
    (session.agent as unknown as { streamFunction: unknown }).streamFunction = () => {
      attempt += 1;
      if (attempt === 1) {
        return createScriptedAssistantStream({
          errorMessage: "429 rate limit exceeded",
        });
      }
      return createScriptedAssistantStream({
        text: "recovered after retry",
      });
    };

    const eventLog = new SessionEventLog();
    registry.set(sessionId, {
      sessionId,
      project: "p",
      runtime: { session } as never,
      eventLog,
    });

    const stream = await runner.sendPrompt(sessionId, "try this", undefined, "run-retry-1");
    await new Response(stream).text();

    await vi.waitFor(() => {
      const last = eventLog.readAfter(0).at(-1)?.event;
      expect(last?.type, JSON.stringify(last)).toBe(EventType.RUN_FINISHED);
    });

    const liveEvents = eventLog.readAfter(0).map((e) => e.event);
    expect(attempt).toBe(2);
    expect(liveEvents.filter((e) => e.type === EventType.RUN_STARTED)).toHaveLength(1);
    expect(
      liveEvents.some(
        (e) => e.type === EventType.CUSTOM && (e as { name?: string }).name === AUTO_RETRY_EVENT,
      ),
    ).toBe(true);
    expect(liveEvents.filter((e) => e.type === EventType.RUN_FINISHED)).toHaveLength(1);

    const liveRecoveredAssistantId = (
      liveEvents.find((e) => e.type === EventType.TEXT_MESSAGE_CHUNK) as {
        messageId: string;
      }
    ).messageId;
    expect(liveRecoveredAssistantId).toMatch(UUID_RE);

    // Reopen from disk: both assistant attempts (failed + recovered) were persisted
    // with two distinct UUIDs and zero UNIQUE collisions.
    const reopened = openSessionManager(manager.getSessionFile()!, ctx.sessionsDir);
    const persistedAssistants = reopened
      .getBranch()
      .filter(
        (e): e is SessionMessageEntry =>
          e.type === "message" && e.message.role === "assistant",
      );

    expect(persistedAssistants).toHaveLength(2);
    const [failedId, recoveredId] = persistedAssistants.map((e) =>
      readPersistedMessageId(e),
    );
    expect(failedId).toMatch(UUID_RE);
    expect(recoveredId).toMatch(UUID_RE);
    expect(failedId).not.toBe(recoveredId);
    expect(recoveredId).toBe(liveRecoveredAssistantId);

    // Zero duplicate-key or post-condition errors.
    expect(
      trace.events.filter(
        (e) =>
          e.eventName === "session.duplicate_message_id_at_persist" ||
          e.eventName === "session.turn_message_identity_mismatch",
      ),
    ).toEqual([]);

    session.dispose();
  });
});

describe("TurnCollector coherence post-condition (§6.4)", () => {
  let ctx: TestWorkerContext;

  beforeEach(() => {
    trace.events.length = 0;
    ctx = createTestWorkerContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function makeCollectorSession(
    manager: ReturnType<typeof createSessionManager>,
    promptImpl: (emit: (event: unknown) => void) => Promise<void>,
  ) {
    const listeners = new Set<(event: unknown) => void>();
    const emit = (event: unknown) => {
      for (const listener of listeners) listener(event);
    };
    const session = {
      isStreaming: false,
      messages: [] as unknown[],
      sessionManager: manager,
      subscribe(cb: (event: unknown) => void) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      prompt: async () => {
        await promptImpl(emit);
      },
      resourceLoader: { getSkills: () => ({ skills: [] }) },
    };
    return { session, emit };
  }

  it("logs a structured log.error on RUN_FINISHED when an emitted messageId is missing from getBranch() without mutating JSONL", async () => {
    const manager = createSessionManager(ctx.projectsRoot, ctx.sessionsDir, {
      id: "postcond-mismatch",
    });
    // Seed a valid persisted user message so the session file exists on disk.
    manager.appendMessage({
      role: "user",
      messageId: "existing-user-id",
      content: "older turn",
      timestamp: 1000,
    } as never);
    const sessionFile = manager.getSessionFile()!;
    const jsonlBefore = readFileSync(sessionFile, "utf8");

    const { session } = makeCollectorSession(manager, async (emit) => {
      emit({ type: "agent_start" });
      emit({
        type: "message_start",
        message: { role: "assistant", messageId: "ghost-assistant-uuid" },
      });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" },
      });
      emit({
        type: "message_end",
        message: { role: "assistant", messageId: "ghost-assistant-uuid" },
      });
      // Deliberately do NOT append ghost-assistant-uuid or promptUserId to manager.
      emit({ type: "agent_end", willRetry: false, messages: [] });
    });

    const collector = startTurnCollector({
      entry: {
        sessionId: "postcond-mismatch",
        project: "p",
        runtime: { session },
        eventLog: new SessionEventLog(),
      } as never,
      runId: "run-mismatch",
      prompt: "trigger mismatch",
      emitMessagesSnapshot: true,
      expandPrompt: false,
      turnBaseline: null,
    });

    const outcome = await collector.finished;
    expect(outcome).toEqual({ status: "complete" });
    collector.stop();

    const errors = trace.events.filter(
      (e) =>
        e.level === "error" &&
        e.eventName === "session.turn_message_identity_mismatch",
    );
    expect(errors).toHaveLength(1);
    const payload = errors[0]!.payload as {
      sessionId: string;
      runId: string;
      terminalType: string;
      missingMessageIds: string[];
    };
    expect(payload.sessionId).toBe("postcond-mismatch");
    expect(payload.runId).toBe("run-mismatch");
    expect(payload.terminalType).toBe(EventType.RUN_FINISHED);
    expect(payload.missingMessageIds).toContain("ghost-assistant-uuid");
    // JSONL file on disk was NOT mutated by the post-condition.
    expect(readFileSync(sessionFile, "utf8")).toBe(jsonlBefore);
  });

  it("degrades to log.warn (no false log.error) on RUN_ERROR / mid-stream abort before message_end", async () => {
    const manager = createSessionManager(ctx.projectsRoot, ctx.sessionsDir, {
      id: "postcond-abort",
    });

    const { session } = makeCollectorSession(manager, async (emit) => {
      emit({ type: "agent_start" });
      emit({
        type: "message_start",
        message: { role: "assistant", messageId: "aborted-assistant-uuid" },
      });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "partial thought" },
      });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "partial text" },
      });
      // Network drop / abort before message_end: Pi intentionally does not persist the partial assistant message.
      throw new Error("network stream aborted");
    });

    const collector = startTurnCollector({
      entry: {
        sessionId: "postcond-abort",
        project: "p",
        runtime: { session },
        eventLog: new SessionEventLog(),
      } as never,
      runId: "run-abort",
      prompt: "will abort",
      emitMessagesSnapshot: false,
      expandPrompt: false,
      turnBaseline: null,
    });

    const outcome = await collector.finished;
    expect(outcome.status).toBe("error");
    collector.stop();

    const errors = trace.events.filter(
      (e) =>
        e.level === "error" &&
        e.eventName === "session.turn_message_identity_mismatch",
    );
    expect(errors).toEqual([]);

    const warns = trace.events.filter(
      (e) =>
        e.level === "warn" &&
        e.eventName === "session.turn_message_identity_mismatch",
    );
    expect(warns).toHaveLength(1);
    const payload = warns[0]!.payload as {
      terminalType: string;
      missingMessageIds: string[];
      incompleteMessageIds: string[];
    };
    expect(payload.terminalType).toBe(EventType.RUN_ERROR);
    // Reasoning id (`aborted-assistant-uuid-reason`) was normalized to `aborted-assistant-uuid`.
    expect(payload.missingMessageIds).toEqual(["aborted-assistant-uuid"]);
    expect(payload.incompleteMessageIds).toEqual(["aborted-assistant-uuid"]);
  });

  it("normalizes REASONING_MESSAGE_CHUNK (-reason suffix) and skips promptUserId when MESSAGES_SNAPSHOT was not emitted", async () => {
    const manager = createSessionManager(ctx.projectsRoot, ctx.sessionsDir, {
      id: "postcond-reasoning-only",
    });

    const { session } = makeCollectorSession(manager, async (emit) => {
      emit({ type: "agent_start" });
      emit({
        type: "message_start",
        message: { role: "assistant", messageId: "reasoning-only-assistant-id" },
      });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "deep thought" },
      });
      emit({
        type: "message_end",
        message: { role: "assistant", messageId: "reasoning-only-assistant-id" },
      });
      manager.appendMessage({
        role: "assistant",
        messageId: "reasoning-only-assistant-id",
        content: [{ type: "thinking", thinking: "deep thought" }],
        api: TEST_MODEL.api,
        provider: TEST_MODEL.provider,
        model: TEST_MODEL.id,
        usage: ZERO_USAGE,
        stopReason: "stop",
        timestamp: 2000,
      } as never);
      emit({ type: "agent_end", willRetry: false, messages: [] });
    });

    const collector = startTurnCollector({
      entry: {
        sessionId: "postcond-reasoning-only",
        project: "p",
        runtime: { session },
        eventLog: new SessionEventLog(),
      } as never,
      runId: "run-reasoning-only",
      prompt: "subagent reasoning only",
      emitMessagesSnapshot: false,
      expandPrompt: false,
      turnBaseline: null,
    });

    const outcome = await collector.finished;
    expect(outcome).toEqual({ status: "complete" });
    collector.stop();

    expect(
      trace.events.filter((e) => e.eventName === "session.turn_message_identity_mismatch"),
    ).toEqual([]);
  });

  it("does not count promptUserId when a turn with emitMessagesSnapshot fails before RUN_STARTED", async () => {
    const manager = createSessionManager(ctx.projectsRoot, ctx.sessionsDir, {
      id: "postcond-preflight-fail",
    });

    const { session } = makeCollectorSession(manager, async () => {
      throw new Error("preflight rejected before agent_start");
    });

    const collector = startTurnCollector({
      entry: {
        sessionId: "postcond-preflight-fail",
        project: "p",
        runtime: { session },
        eventLog: new SessionEventLog(),
      } as never,
      runId: "run-preflight-fail",
      prompt: "never emitted",
      emitMessagesSnapshot: true,
      expandPrompt: false,
      turnBaseline: null,
    });

    const outcome = await collector.finished;
    expect(outcome.status).toBe("error");
    collector.stop();

    expect(
      trace.events.filter((e) => e.eventName === "session.turn_message_identity_mismatch"),
    ).toEqual([]);
  });
});
