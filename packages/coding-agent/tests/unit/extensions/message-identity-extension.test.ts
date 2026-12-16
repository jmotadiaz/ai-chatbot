import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  type AgentSessionEvent,
  type ExtensionAPI,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import registerMessageIdentityExtension, {
  MESSAGE_IDENTITY_EXTENSION_NAME,
} from "../../../src/extensions/message-identity/index";
import {
  attachMessageIdentityGate,
  createSessionManager,
  openSessionManager,
  readMessageId,
  readPersistedMessageId,
} from "../../../src/session/message-identity";

type HookHandler = (event: any, ctx: any) => any;

function createMockExtensionHarness() {
  const handlers = new Map<string, HookHandler[]>();
  const api = {
    on(event: string, handler: HookHandler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
  } as unknown as ExtensionAPI;

  registerMessageIdentityExtension(api);

  return {
    fire(eventName: string, event: any, sessionManager: unknown) {
      const list = handlers.get(eventName) ?? [];
      let lastResult: any;
      for (const handler of list) {
        lastResult = handler(event, { sessionManager });
      }
      return lastResult;
    },
  };
}

function makeAssistantMessage(extra: Record<string, unknown> = {}) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text: "hello" }],
    api: "messages" as const,
    provider: "anthropic",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: 2000,
    ...extra,
  };
}

function makeToolResultMessage(toolCallId: string, extra: Record<string, unknown> = {}) {
  return {
    role: "toolResult" as const,
    toolCallId,
    toolName: "read",
    content: [{ type: "text" as const, text: "ok" }],
    isError: false,
    timestamp: 3000,
    ...extra,
  };
}

describe("message-identity extension (hook unit tests)", () => {
  it("stamps initial user prompt in message_start and keeps message_end idempotent (no double-stamping)", () => {
    const harness = createMockExtensionHarness();
    const manager = SessionManager.inMemory("/tmp/ext-user-init");
    const identity = attachMessageIdentityGate(manager);

    identity.setPendingPromptUser("prompt-uuid-1", "original client text");

    const userMsg: Record<string, unknown> = {
      role: "user",
      content: "<skill>expanded</skill>\noriginal client text",
      timestamp: 1000,
    };

    harness.fire("message_start", { type: "message_start", message: userMsg }, manager);
    expect(userMsg.messageId).toBe("prompt-uuid-1");
    expect(userMsg.clientPromptText).toBe("original client text");
    // Pending prompt user was consumed exactly once.
    expect(identity.consumePendingPromptUser()).toBeNull();

    // message_end sees the existing messageId and returns undefined (no overwrite).
    const endResult = harness.fire("message_end", { type: "message_end", message: userMsg }, manager);
    expect(endResult).toBeUndefined();
    expect(userMsg.messageId).toBe("prompt-uuid-1");
    expect(userMsg.clientPromptText).toBe("original client text");
  });

  it("mints a fresh UUID in message_start for queued user messages (followUp / steer) without pendingPromptUser", () => {
    const harness = createMockExtensionHarness();
    const manager = SessionManager.inMemory("/tmp/ext-user-queued");
    attachMessageIdentityGate(manager);

    const queuedMsg: Record<string, unknown> = {
      role: "user",
      content: "please also check tests",
      timestamp: 1500,
    };

    harness.fire("message_start", { type: "message_start", message: queuedMsg }, manager);
    const mintedId = readMessageId(queuedMsg);
    expect(mintedId).toBeTruthy();

    // Idempotent in message_end
    const endResult = harness.fire("message_end", { type: "message_end", message: queuedMsg }, manager);
    expect(endResult).toBeUndefined();
    expect(readMessageId(queuedMsg)).toBe(mintedId);
  });

  it("falls back to stamping user in message_end when message_start was skipped", () => {
    const harness = createMockExtensionHarness();
    const manager = SessionManager.inMemory("/tmp/ext-user-fallback");
    const identity = attachMessageIdentityGate(manager);
    identity.setPendingPromptUser("prompt-fallback-1", "client text");

    const userMsg = { role: "user", content: "expanded", timestamp: 1000 };
    const endResult = harness.fire("message_end", { type: "message_end", message: userMsg }, manager);
    expect(endResult?.message?.messageId).toBe("prompt-fallback-1");
    expect(endResult?.message?.clientPromptText).toBe("client text");
  });

  it("correlates assistant message_start clone with message_end finalMessage and returns replacement", () => {
    const harness = createMockExtensionHarness();
    const manager = SessionManager.inMemory("/tmp/ext-assistant");
    const identity = attachMessageIdentityGate(manager);

    // Pi emits a shallow clone on message_start and the original finalMessage on message_end (F4).
    const partialClone = makeAssistantMessage({ content: [] });
    const finalMessage = makeAssistantMessage({ content: [{ type: "text", text: "done" }] });

    harness.fire("message_start", { type: "message_start", message: partialClone }, manager);
    const activeId = identity.currentAssistantId();
    expect(activeId).toBeTruthy();
    expect(readMessageId(partialClone)).toBe(activeId);
    expect(readMessageId(finalMessage)).toBeUndefined();

    const endResult = harness.fire("message_end", { type: "message_end", message: finalMessage }, manager);
    expect(readMessageId(endResult?.message)).toBe(activeId);
    expect(identity.currentAssistantId()).toBeNull();

    // A second assistant attempt (e.g. auto_retry) gets a distinct UUID.
    const retryClone = makeAssistantMessage();
    const retryFinal = makeAssistantMessage();
    harness.fire("message_start", { type: "message_start", message: retryClone }, manager);
    const retryId = identity.currentAssistantId();
    expect(retryId).toBeTruthy();
    expect(retryId).not.toBe(activeId);
    const retryEnd = harness.fire("message_end", { type: "message_end", message: retryFinal }, manager);
    expect(readMessageId(retryEnd?.message)).toBe(retryId);
  });

  it("consumes pre-minted toolResult ids (including parallel tools) and falls back cleanly without tool_execution_end", () => {
    const harness = createMockExtensionHarness();
    const manager = SessionManager.inMemory("/tmp/ext-tool-result");
    const identity = attachMessageIdentityGate(manager);

    // Parallel tool_execution_end calls mint ids keyed by Pi's real toolCallId.
    const idA = identity.getOrCreateToolResultId("real-tc-a");
    const idB = identity.getOrCreateToolResultId("real-tc-b");
    expect(idA).not.toBe(idB);

    // Deliver message_end out of order (B before A).
    const resB = harness.fire(
      "message_end",
      { type: "message_end", message: makeToolResultMessage("real-tc-b") },
      manager,
    );
    const resA = harness.fire(
      "message_end",
      { type: "message_end", message: makeToolResultMessage("real-tc-a") },
      manager,
    );
    expect(readMessageId(resB?.message)).toBe(idB);
    expect(readMessageId(resA?.message)).toBe(idA);

    // Fallback path: toolResult message_end without prior tool_execution_end.
    const resFallback = harness.fire(
      "message_end",
      { type: "message_end", message: makeToolResultMessage("truncated-tc-c") },
      manager,
    );
    const fallbackId = readMessageId(resFallback?.message);
    expect(fallbackId).toBeTruthy();
    expect(fallbackId).not.toBe(idA);
    expect(fallbackId).not.toBe(idB);
  });

  it("does not leak stale ids across turns after resetTurn()", () => {
    const harness = createMockExtensionHarness();
    const manager = SessionManager.inMemory("/tmp/ext-reset");
    const identity = attachMessageIdentityGate(manager);

    identity.setPendingPromptUser("stale-user-id", "stale");
    const staleAssistant = identity.startAssistant("stale-assistant-id");
    const staleTool = identity.getOrCreateToolResultId("stale-tc");

    // Simulate an aborted turn calling resetTurn().
    identity.resetTurn();

    const nextUser = { role: "user", content: "next turn", timestamp: 2000 };
    harness.fire("message_start", { type: "message_start", message: nextUser }, manager);
    expect(readMessageId(nextUser)).toBeTruthy();
    expect(readMessageId(nextUser)).not.toBe("stale-user-id");

    const nextAssistantEnd = harness.fire(
      "message_end",
      { type: "message_end", message: makeAssistantMessage() },
      manager,
    );
    expect(readMessageId(nextAssistantEnd?.message)).toBeTruthy();
    expect(readMessageId(nextAssistantEnd?.message)).not.toBe(staleAssistant);

    const nextToolEnd = harness.fire(
      "message_end",
      { type: "message_end", message: makeToolResultMessage("stale-tc") },
      manager,
    );
    expect(readMessageId(nextToolEnd?.message)).toBeTruthy();
    expect(readMessageId(nextToolEnd?.message)).not.toBe(staleTool);
  });

  it("is a safe no-op when sessionManager has no attached SessionMessageIdentity", () => {
    const harness = createMockExtensionHarness();
    const ungated = SessionManager.inMemory("/tmp/ext-ungated");

    const userMsg = { role: "user", content: "hi", timestamp: 1000 };
    harness.fire("message_start", { type: "message_start", message: userMsg }, ungated);
    expect(readMessageId(userMsg)).toBeUndefined();
    expect(
      harness.fire("message_end", { type: "message_end", message: makeAssistantMessage() }, ungated),
    ).toBeUndefined();
  });
});

describe("message-identity extension with real Pi 1.10.0 AgentSession", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), "pi-message-identity-ext-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("runs _replaceMessageInPlace before session.subscribe and appendMessage, round-tripping through disk", async () => {
    const manager = createSessionManager(tmpDir, tmpDir);
    const identity = attachMessageIdentityGate(manager);

    const resourceLoader = new DefaultResourceLoader({
      cwd: tmpDir,
      agentDir: tmpDir,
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
      cwd: tmpDir,
      agentDir: tmpDir,
      resourceLoader,
      sessionManager: manager,
      noTools: "all",
    });
    await session.bindExtensions({ mode: "rpc" });

    const observedEndIds: Array<{ role: string; messageId: string | undefined }> = [];
    session.subscribe((event: AgentSessionEvent) => {
      if (event.type === "message_end") {
        observedEndIds.push({
          role: event.message.role,
          messageId: readMessageId(event.message),
        });
      }
    });

    const handleAgentEvent = (
      session as unknown as { _handleAgentEvent: (event: unknown) => Promise<void> }
    )._handleAgentEvent;

    // 1. Initial user message (exact same object travels start -> end -> appendMessage)
    const promptUserId = "worker-user-pk-1";
    identity.setPendingPromptUser(promptUserId, "raw prompt");
    const userMsg = { role: "user" as const, content: "expanded prompt", timestamp: 1000 };
    await handleAgentEvent({ type: "message_start", message: userMsg });
    await handleAgentEvent({ type: "message_end", message: userMsg });

    // 2. Assistant message: shallow clone on message_start, original finalMessage on message_end
    const finalAssistant = makeAssistantMessage({
      content: [{ type: "text", text: "final answer" }],
    });
    await handleAgentEvent({
      type: "message_start",
      message: { ...finalAssistant, content: [] },
    });
    const expectedAssistantId = identity.currentAssistantId()!;
    expect(expectedAssistantId).toBeTruthy();
    await handleAgentEvent({ type: "message_end", message: finalAssistant });

    // Verify _replaceMessageInPlace mutated finalAssistant in place!
    expect(readMessageId(finalAssistant)).toBe(expectedAssistantId);

    // 3. ToolResult message with pre-minted id from tool_execution_end
    const expectedToolResultId = identity.getOrCreateToolResultId("real-tool-call-1");
    const toolResultMsg = makeToolResultMessage("real-tool-call-1");
    await handleAgentEvent({ type: "message_start", message: toolResultMsg });
    await handleAgentEvent({ type: "message_end", message: toolResultMsg });

    // Verify _replaceMessageInPlace mutated toolResultMsg in place!
    expect(readMessageId(toolResultMsg)).toBe(expectedToolResultId);

    // Verify session.subscribe listeners saw the exact stamped ids BEFORE appendMessage!
    expect(observedEndIds).toEqual([
      { role: "user", messageId: promptUserId },
      { role: "assistant", messageId: expectedAssistantId },
      { role: "toolResult", messageId: expectedToolResultId },
    ]);

    // Reload from disk via openSessionManager and verify exact round-trip persistence!
    const sessionFile = manager.getSessionFile();
    expect(sessionFile).toBeDefined();
    const reopened = openSessionManager(sessionFile!, tmpDir);
    const persisted = reopened
      .getEntries()
      .filter((e): e is SessionMessageEntry => e.type === "message");

    expect(persisted.map((e) => ({ role: e.message.role, id: readPersistedMessageId(e) }))).toEqual([
      { role: "user", id: promptUserId },
      { role: "assistant", id: expectedAssistantId },
      { role: "toolResult", id: expectedToolResultId },
    ]);
    expect(
      (persisted[0]!.message as unknown as { clientPromptText?: string }).clientPromptText,
    ).toBe("raw prompt");

    session.dispose();
  });
});
