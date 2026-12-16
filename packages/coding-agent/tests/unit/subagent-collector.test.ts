import { describe, it, expect, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { startTurnCollector, type TurnCollectorOptions } from "../../src/session/turn-collector";
import { attachMessageIdentityGate } from "../../src/session/message-identity";
import { SessionEventLog } from "../../src/agui/event-log";
import { AguiEventType as EventType } from "../../src/agui/agui-event";

type Listener = (event: unknown) => void;

/** Pi session double: the unified collector owns `prompt`, so the double does. */
function fakeChildSession(promptImpl: () => Promise<void> = () => new Promise(() => {})) {
  const listeners = new Set<Listener>();
  const prompt = vi.fn((_text: string, _options?: unknown) => promptImpl());
  return {
    isStreaming: false,
    messages: [] as unknown[],
    prompt,
    subscribe(cb: Listener) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    __emit(event: unknown) {
      for (const listener of listeners) listener(event);
    },
  };
}

function startChildCollector(
  session: ReturnType<typeof fakeChildSession>,
  overrides: Partial<
    Pick<
      TurnCollectorOptions,
      "emitMessagesSnapshot" | "expandPrompt" | "messages"
    >
  > = {},
) {
  const eventLog = new SessionEventLog();
  const entry = {
    sessionId: "child-1",
    project: "p",
    parentSessionId: "parent-1",
    parentToolCallId: "tool-1",
    runtime: { session },
    eventLog,
    snapshotCursorSeq: 0,
    activeRun: undefined as undefined | { runId: string },
  };
  // Subagent policy: fixed by runSubagent at instantiation. No snapshot (the
  // dedicated view starts from getSessionSnapshot), no client prompt expansion.
  const collector = startTurnCollector({
    entry: entry as never,
    runId: "run-1",
    prompt: "do the task",
    emitMessagesSnapshot: false,
    expandPrompt: false,
    turnBaseline: null,
    ...overrides,
  });
  return { entry, eventLog, collector };
}

const eventTypes = (eventLog: SessionEventLog) =>
  eventLog.readAfter(0).map((logged) => logged.event.type);

describe("startTurnCollector (Subagent run)", () => {
  it("appends translated AG-UI events and closes the child log without a redundant snapshot or diff", async () => {
    const session = fakeChildSession(async () => {});
    const { eventLog, collector } = startChildCollector(session);

    session.__emit({ type: "agent_start" });
    session.__emit({
      type: "message_start",
      message: { role: "assistant", timestamp: 123, content: [] },
    });
    const outcome = await collector.finished;

    expect(outcome).toEqual({ status: "complete" });
    expect(session.prompt).toHaveBeenCalledWith("do the task", undefined);
    const types = eventTypes(eventLog);
    expect(types).toContain(EventType.RUN_STARTED);
    expect(types).not.toContain(EventType.MESSAGES_SNAPSHOT);
    expect(types).not.toContain(EventType.CUSTOM);
    expect(types.at(-1)).toBe(EventType.RUN_FINISHED);
  });

  it("advances snapshotCursorSeq on message_end", () => {
    const session = fakeChildSession();
    const { entry, eventLog, collector } = startChildCollector(session);

    session.__emit({
      type: "message_end",
      message: { role: "assistant", timestamp: 1, content: [] },
    });

    expect(entry.snapshotCursorSeq).toBe(eventLog.lastSeq);
    collector.stop();
  });

  it("stop() unsubscribes the collector", () => {
    const session = fakeChildSession();
    const { eventLog, collector } = startChildCollector(session);
    collector.stop();

    const before = eventLog.lastSeq;
    session.__emit({ type: "agent_start" });
    expect(eventLog.lastSeq).toBe(before);
  });

  it("a Subagent run whose session.prompt throws closes its log with RUN_ERROR", async () => {
    const failure = new Error("subagent boom");
    const session = fakeChildSession(async () => {
      throw failure;
    });
    const { entry, eventLog, collector } = startChildCollector(session);

    session.__emit({ type: "agent_start" });
    const outcome = await collector.finished;

    expect(outcome).toMatchObject({ status: "error", error: failure });
    const events = eventLog.readAfter(0).map((logged) => logged.event);
    const runError = events.find((event) => event.type === EventType.RUN_ERROR);
    expect(runError).toMatchObject({
      type: EventType.RUN_ERROR,
      threadId: "child-1",
      runId: "run-1",
    });
    expect(String((runError as { message?: string }).message)).toContain("subagent boom");
    expect(events.filter((event) => event.type === EventType.RUN_FINISHED)).toHaveLength(0);
    expect(events.some((event) => event.type === EventType.MESSAGES_SNAPSHOT)).toBe(false);
    expect(entry.activeRun).toBeUndefined();
  });
  it("registers promptUserId on SessionMessageIdentity even when emitMessagesSnapshot is false and resets on stop()", () => {
    const manager = SessionManager.inMemory("/tmp/subagent-identity-test");
    const identity = attachMessageIdentityGate(manager);
    const session = Object.assign(fakeChildSession(), { sessionManager: manager });
    const { collector } = startChildCollector(session);

    const pending = identity.consumePendingPromptUser();
    expect(pending).not.toBeNull();
    expect(pending!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(pending!.clientPromptText).toBe("do the task");

    // Seed in-flight assistant & tool state to verify stop() clears everything.
    identity.startAssistant("in-flight-assistant");
    identity.getOrCreateToolResultId("in-flight-tool");
    collector.stop();

    expect(identity.currentAssistantId()).toBeNull();
    expect(identity.takeToolResultId("in-flight-tool")).toBeNull();
    expect(identity.consumePendingPromptUser()).toBeNull();
  });
});

describe("startTurnCollector (explicit snapshot option)", () => {
  it("emits MESSAGES_SNAPSHOT on RUN_STARTED overwriting client optimistic id while preserving content", async () => {
    const session = fakeChildSession(async () => {});
    const multipartContent = [
      { type: "text", text: "do the task" },
      { type: "image", source: { type: "data", value: "aW1n", mimeType: "image/png" } },
    ];
    const { eventLog, collector } = startChildCollector(session, {
      emitMessagesSnapshot: true,
      expandPrompt: false,
      messages: [{ id: "optimistic-client-123", role: "user", content: multipartContent }],
    });

    session.__emit({ type: "agent_start" });
    await collector.finished;

    const snapshots = eventLog
      .readAfter(0)
      .map((l) => l.event)
      .filter((e) => e.type === EventType.MESSAGES_SNAPSHOT) as Array<{
      messages: Array<{ id: string; role: string; content: unknown }>;
    }>;
    expect(snapshots).toHaveLength(1);
    const lastUser = snapshots[0]!.messages.at(-1)!;
    expect(lastUser.id).not.toBe("optimistic-client-123");
    expect(lastUser.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(lastUser.role).toBe("user");
    expect(lastUser.content).toEqual(multipartContent);
  });
});
