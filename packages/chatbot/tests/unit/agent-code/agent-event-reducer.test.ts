import { EventType, type BaseEvent, type Message } from "@ag-ui/client";
import type { CommentThread } from "coding-agent/protocol";
import { describe, it, expect } from "vitest";
import {
  reduceAgentEvent,
  type AgentEventReduceResult,
} from "@/lib/features/code/coding-agent-session-store/agent-event-reducer";
import type {
  ControlState,
  PublicSnapshot,
} from "@/lib/features/code/coding-agent-session-store";
import { pruneTurnFilesMap } from "@/lib/features/code/turn-files";

function snapshot(overrides: Partial<PublicSnapshot> = {}): PublicSnapshot {
  return {
    messages: [],
    isRunning: false,
    isLoading: false,
    status: { kind: "idle" },
    error: null,
    renderKeyByMessageId: new Map(),
    toolErrors: new Map(),
    toolTimings: new Map(),
    turnFiles: new Map(),
    pendingQueues: { steering: [], followUp: [] },
    commentThreads: [],
    activeTurnThreadIds: [],
    commentTurnUserMessageIdByThreadId: {},
    ...overrides,
  };
}

function control(overrides: Partial<ControlState> = {}): ControlState {
  return {
    cursor: null,
    pendingTerminalCursor: null,
    shouldReconnect: false,
    pendingOptimisticId: null,
    ...overrides,
  };
}

const cursorEvent = (
  value: { epoch: string; seq: number; terminal?: boolean },
): BaseEvent =>
  ({
    type: EventType.CUSTOM,
    name: "coding_agent_cursor",
    value,
  }) as BaseEvent;

const queueUpdateEvent = (value: {
  steering: string[];
  followUp: string[];
}): BaseEvent =>
  ({
    type: EventType.CUSTOM,
    name: "coding_agent_queue_update",
    value,
  }) as BaseEvent;

const filesChangedEvent = (value: {
  assistantMessageId?: string;
  files: Array<{ path: string; status: string }>;
}): BaseEvent =>
  ({
    type: EventType.CUSTOM,
    name: "coding_agent_files_changed",
    value,
  }) as BaseEvent;

const turnStartedEvent = (value: {
  userMessageId: string;
  threads: CommentThread[];
  activeTurnThreadIds: string[];
}): BaseEvent =>
  ({
    type: EventType.CUSTOM,
    name: "coding_agent_comment_threads_turn_started",
    value,
  }) as BaseEvent;

function thread(overrides: Partial<CommentThread> = {}): CommentThread {
  return {
    id: "t1",
    anchor: {
      kind: "file",
      path: "src/a.ts",
      startLine: 3,
      endLine: 3,
      excerpt: "const x = 1;",
    },
    resolved: false,
    messages: [
      {
        id: "m1",
        author: "user",
        text: "why?",
        userMessageId: "u1",
        timestamp: 1,
      },
    ],
    ...overrides,
  };
}

describe("reduceAgentEvent", () => {
  it("returns only a control patch for a cursor-only event", () => {
    const result = reduceAgentEvent(
      cursorEvent({ epoch: "e1", seq: 7 }),
      snapshot(),
      control(),
    );
    expect(result).toEqual({
      controlPatch: { cursor: { epoch: "e1", seq: 7 } },
    });
    expect(result.snapshotPatch).toBeUndefined();
    expect(result.defer).toBeUndefined();
  });

  it("retains a terminal cursor without promoting it until the terminal event", () => {
    const pending = reduceAgentEvent(
      cursorEvent({ epoch: "e1", seq: 8, terminal: true }),
      snapshot(),
      control(),
    );
    expect(pending.controlPatch).toEqual({
      pendingTerminalCursor: { epoch: "e1", seq: 8 },
    });
    expect(pending.snapshotPatch).toBeUndefined();

    const finished = reduceAgentEvent(
      { type: EventType.RUN_FINISHED } as BaseEvent,
      snapshot({ isRunning: true, status: { kind: "writing" } }),
      control({
        cursor: { epoch: "e1", seq: 4 },
        pendingTerminalCursor: { epoch: "e1", seq: 8 },
        shouldReconnect: true,
        pendingOptimisticId: "optimistic-1",
      }),
    );
    expect(finished.controlPatch).toEqual({
      cursor: { epoch: "e1", seq: 8 },
      pendingTerminalCursor: null,
      shouldReconnect: false,
      pendingOptimisticId: null,
    });
    expect(finished.snapshotPatch).toMatchObject({
      isRunning: false,
      status: { kind: "idle" },
    });
    expect(finished.defer).toBe(false);
  });

  it("patches RUN_STARTED with reconnect flag, resets timings and preserves accumulated tool errors", () => {
    const initial = snapshot({
      isRunning: false,
      error: "old",
      toolErrors: new Map([["t1", true]]),
      toolTimings: new Map([["t1", { startedAt: 1, finishedAt: 2 }]]),
    });
    const result = reduceAgentEvent(
      { type: EventType.RUN_STARTED, threadId: "s", runId: "r" } as BaseEvent,
      initial,
      control(),
    );
    expect(result.controlPatch).toEqual({ shouldReconnect: true });
    expect(result.snapshotPatch).toMatchObject({
      isRunning: true,
      error: null,
    });
    // toolCallIds are unique across Turns: an earlier Turn's rejected call
    // must stay errored after the next RUN_STARTED.
    expect(result.snapshotPatch?.toolErrors).toBeUndefined();
    expect(result.snapshotPatch?.toolTimings?.size).toBe(0);
    expect(result.defer).toBe(false);
  });

  it("stores raw queue updates", () => {
    const result = reduceAgentEvent(
      queueUpdateEvent({ steering: ["steer"], followUp: ["queue"] }),
      snapshot(),
      control(),
    );
    expect(result.snapshotPatch).toEqual({
      pendingQueues: { steering: ["steer"], followUp: ["queue"] },
    });
    expect(result.defer).toBe(false);
  });

  it("anchors changed files to the explicit assistant id or the last assistant fallback", () => {
    const explicit = reduceAgentEvent(
      filesChangedEvent({
        assistantMessageId: "explicit",
        files: [{ path: "src/a.ts", status: "modified" }],
      }),
      snapshot({ messages: [{ id: "a1", role: "assistant", content: "" }] }),
      control(),
    );
    expect(explicit.snapshotPatch?.turnFiles?.get("explicit")).toEqual([
      { path: "src/a.ts", status: "modified" },
    ]);

    const fallback = reduceAgentEvent(
      filesChangedEvent({
        files: [{ path: "src/b.ts", status: "added" }],
      }),
      snapshot({
        messages: [
          { id: "a1", role: "assistant", content: "first" },
          { id: "u1", role: "user", content: "last" },
        ],
      }),
      control(),
    );
    expect(fallback.snapshotPatch?.turnFiles?.get("a1")).toEqual([
      { path: "src/b.ts", status: "added" },
    ]);
  });

  it("records tool timings and errors on step events with deferred emission", () => {
    const started = reduceAgentEvent(
      {
        type: EventType.STEP_STARTED,
        stepName: "tool:bash",
        timestamp: 100,
        rawEvent: { toolCallId: "t1" },
      } as BaseEvent,
      snapshot(),
      control(),
    );
    expect(started.snapshotPatch).toMatchObject({
      status: { kind: "step_running", stepName: "tool:bash" },
    });
    expect(started.snapshotPatch?.toolTimings?.get("t1")).toEqual({
      startedAt: 100,
      finishedAt: undefined,
    });
    expect(started.defer).toBe(true);

    const finished = reduceAgentEvent(
      {
        type: EventType.STEP_FINISHED,
        stepName: "tool:bash",
        timestamp: 250,
        rawEvent: { toolCallId: "t1", isError: true },
      } as BaseEvent,
      snapshot({
        toolTimings: new Map([["t1", { startedAt: 100 }]]),
      }),
      control(),
    );
    expect(finished.snapshotPatch?.toolTimings?.get("t1")).toEqual({
      startedAt: 100,
      finishedAt: 250,
    });
    expect(finished.snapshotPatch?.toolErrors?.get("t1")).toBe(true);
    expect(finished.defer).toBe(true);
  });

  it("binds the pending optimistic id on MESSAGES_SNAPSHOT and prunes turn files", () => {
    const eventMessages: Message[] = [
      { id: "u1", role: "user", content: "earlier" },
      { id: "worker-uuid", role: "user", content: "optimistic" },
    ];
    const result: AgentEventReduceResult = reduceAgentEvent(
      {
        type: EventType.MESSAGES_SNAPSHOT,
        messages: eventMessages,
      } as BaseEvent,
      snapshot({
        error: "stale",
        renderKeyByMessageId: new Map([["old", "optimistic-old"]]),
        turnFiles: pruneTurnFilesMap(
          new Map([
            ["u1", [{ path: "src/a.ts", status: "modified" }]],
            ["abandoned", [{ path: "src/b.ts", status: "deleted" }]],
          ]),
          new Set(["u1", "worker-uuid"]),
        ),
      }),
      control({ pendingOptimisticId: "optimistic-uuid" }),
    );
    expect(result.controlPatch).toEqual({ pendingOptimisticId: null });
    expect(result.snapshotPatch?.messages).toEqual(eventMessages);
    expect(result.snapshotPatch?.messages).not.toBe(eventMessages);
    expect(result.snapshotPatch?.error).toBeNull();
    expect(
      result.snapshotPatch?.renderKeyByMessageId?.get("worker-uuid"),
    ).toBe("optimistic-uuid");
    expect(result.snapshotPatch?.renderKeyByMessageId?.size).toBe(2);
    expect([...(result.snapshotPatch?.turnFiles?.keys() ?? [])]).toEqual([
      "u1",
    ]);
    expect(result.defer).toBe(false);
  });

  it("merges comment threads turn-started events idempotently and dedupes active ids", () => {
    const event = turnStartedEvent({
      userMessageId: "u1",
      threads: [thread()],
      activeTurnThreadIds: ["t1", "t2", "t1"],
    });
    const first = reduceAgentEvent(event, snapshot(), control());
    expect(first.snapshotPatch?.commentThreads).toEqual([thread()]);
    expect(first.snapshotPatch?.activeTurnThreadIds).toEqual(["t1", "t2"]);
    expect(first.defer).toBe(false);

    const existing = [
      thread({
        messages: [
          ...thread().messages,
          {
            id: "a1",
            author: "agent",
            text: "because",
            userMessageId: "u1",
            timestamp: 2,
          },
        ],
      }),
    ];
    const replay = reduceAgentEvent(
      event,
      snapshot({ commentThreads: existing }),
      control(),
    );
    expect(replay.snapshotPatch?.commentThreads).toEqual(existing);
    expect(replay.snapshotPatch?.commentThreads?.[0]?.messages).toHaveLength(2);
  });

  it("records tool errors from TOOL_CALL_RESULT and snapshot tool messages", () => {
    const fromResult = reduceAgentEvent(
      {
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: "t1",
        content: "rejected",
        isError: true,
      } as BaseEvent,
      snapshot(),
      control(),
    );
    expect(fromResult.snapshotPatch?.toolErrors?.get("t1")).toBe(true);

    const fromSnapshot = reduceAgentEvent(
      {
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: "r1", role: "tool", toolCallId: "t2", content: "no", isError: true },
        ],
      } as BaseEvent,
      snapshot({ toolErrors: new Map([["t1", true]]) }),
      control(),
    );
    expect(fromSnapshot.snapshotPatch?.toolErrors?.get("t1")).toBe(true);
    expect(fromSnapshot.snapshotPatch?.toolErrors?.get("t2")).toBe(true);
  });

  it("tracks each thread's owning Turn userMessageId and preserves it across RUN_FINISHED", () => {
    const turn = reduceAgentEvent(
      turnStartedEvent({
        userMessageId: "u2",
        threads: [
          thread({
            messages: [
              ...thread().messages,
              {
                id: "m2",
                author: "user",
                text: "follow-up",
                userMessageId: "u2",
                timestamp: 3,
              },
            ],
          }),
          thread({ id: "t-other" }),
        ],
        activeTurnThreadIds: ["t1"],
      }),
      snapshot(),
      control(),
    );
    expect(turn.snapshotPatch?.commentTurnUserMessageIdByThreadId).toEqual({
      t1: "u2",
    });

    const finished = reduceAgentEvent(
      { type: EventType.RUN_FINISHED } as BaseEvent,
      snapshot({
        isRunning: true,
        commentTurnUserMessageIdByThreadId: { t1: "u2" },
      }),
      control(),
    );
    expect(
      finished.snapshotPatch?.commentTurnUserMessageIdByThreadId,
    ).toBeUndefined();
  });

  it("reopens a resolved thread when a reply adds a new message and ignores older replayed events", () => {
    const resolved = [
      thread({
        resolved: true,
        messages: [
          ...thread().messages,
          {
            id: "m2",
            author: "agent",
            text: "done",
            userMessageId: "u1",
            timestamp: 2,
          },
        ],
      }),
    ];
    const reopened = reduceAgentEvent(
      turnStartedEvent({
        userMessageId: "u2",
        threads: [
          thread({
            resolved: false,
            messages: [
              ...resolved[0]!.messages,
              {
                id: "m3",
                author: "user",
                text: "reopen please",
                userMessageId: "u2",
                timestamp: 3,
              },
            ],
          }),
        ],
        activeTurnThreadIds: ["t1"],
      }),
      snapshot({ commentThreads: resolved }),
      control(),
    );
    const reopenedThread = reopened.snapshotPatch?.commentThreads?.[0];
    expect(reopenedThread?.resolved).toBe(false);
    expect(reopenedThread?.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);

    // Replaying an older event containing only known messages keeps the newer
    // local resolution.
    const replay = reduceAgentEvent(
      turnStartedEvent({
        userMessageId: "u1",
        threads: [thread({ resolved: false })],
        activeTurnThreadIds: ["t1"],
      }),
      snapshot({ commentThreads: [thread({ resolved: true })] }),
      control(),
    );
    expect(replay.snapshotPatch?.commentThreads?.[0]?.resolved).toBe(true);
  });

  it("does not regress resolved threads on replayed turn-started events", () => {
    const resolved = [thread({ resolved: true })];
    const replayed = reduceAgentEvent(
      turnStartedEvent({
        userMessageId: "u1",
        threads: [thread({ resolved: false })],
        activeTurnThreadIds: ["t1"],
      }),
      snapshot({ commentThreads: resolved }),
      control(),
    );
    expect(replayed.snapshotPatch?.commentThreads?.[0]?.resolved).toBe(true);

    const newlyResolved = reduceAgentEvent(
      turnStartedEvent({
        userMessageId: "u2",
        threads: [
          thread({
            resolved: true,
            messages: [
              ...thread().messages,
              {
                id: "m-new",
                author: "user",
                text: "resolved on a newer turn",
                userMessageId: "u2",
                timestamp: 3,
              },
            ],
          }),
        ],
        activeTurnThreadIds: ["t1"],
      }),
      snapshot({ commentThreads: [thread({ resolved: false })] }),
      control(),
    );
    expect(newlyResolved.snapshotPatch?.commentThreads?.[0]?.resolved).toBe(
      true,
    );
  });

  it("clears activeTurnThreadIds on RUN_FINISHED and RUN_ERROR", () => {
    const finished = reduceAgentEvent(
      { type: EventType.RUN_FINISHED } as BaseEvent,
      snapshot({ isRunning: true, activeTurnThreadIds: ["t1"] }),
      control(),
    );
    expect(finished.snapshotPatch?.activeTurnThreadIds).toEqual([]);

    const errored = reduceAgentEvent(
      { type: EventType.RUN_ERROR, message: "boom" } as BaseEvent,
      snapshot({ isRunning: true, activeTurnThreadIds: ["t1"] }),
      control(),
    );
    expect(errored.snapshotPatch?.activeTurnThreadIds).toEqual([]);
  });

  it("clears pending optimistic state and surfaces RUN_ERROR in the banner", () => {
    const result = reduceAgentEvent(
      {
        type: EventType.RUN_ERROR,
        threadId: "s",
        runId: "r",
        message: "boom",
      } as BaseEvent,
      snapshot({ isRunning: true, status: { kind: "writing" } }),
      control({ pendingOptimisticId: "optimistic-1", shouldReconnect: true }),
    );
    expect(result.controlPatch).toEqual({
      shouldReconnect: false,
      pendingOptimisticId: null,
    });
    expect(result.snapshotPatch).toMatchObject({
      isRunning: false,
      status: { kind: "idle" },
      error: "boom",
    });

    const fallback = reduceAgentEvent(
      { type: EventType.RUN_ERROR, message: "" } as BaseEvent,
      snapshot({ isRunning: true }),
      control(),
    );
    expect(fallback.snapshotPatch?.error).toBe("Turn failed");
  });
});
