import { EventType, type BaseEvent, type Message } from "@ag-ui/client";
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

  it("patches RUN_STARTED with reconnect flag and reset tool state", () => {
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
    expect(result.snapshotPatch?.toolErrors?.size).toBe(0);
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
