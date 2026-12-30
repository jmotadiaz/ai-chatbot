import { describe, it, expect } from "vitest";
import {
  AguiEventType,
  FILES_CHANGED_EVENT,
  CODING_AGENT_CURSOR_EVENT,
  AUTO_RETRY_EVENT,
  QUEUE_UPDATE_EVENT,
  CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT,
  isTerminal,
  deltaKey,
  trackOpen,
  isSyncPoint,
  isFilesChangedCustom,
  isCursorCustom,
  isAutoRetryCustom,
  isQueueUpdateCustom,
  isCommentThreadsTurnStartedCustom,
  assertNever,
  type AguiEvent,
  type KnownAguiEvent,
  type OpenEventsState,
} from "../../src/agui/agui-event";

function makeState(): OpenEventsState {
  return {
    openToolCalls: new Map(),
    openSteps: new Map(),
  };
}

describe("agui-event helpers", () => {
  it("isTerminal returns true only for RUN_FINISHED and RUN_ERROR", () => {
    expect(isTerminal({ type: AguiEventType.RUN_FINISHED, threadId: "t", runId: "r", timestamp: 1 })).toBe(true);
    expect(isTerminal({ type: AguiEventType.RUN_ERROR, threadId: "t", runId: "r", message: "boom", timestamp: 1 })).toBe(true);
    expect(isTerminal({ type: AguiEventType.RUN_STARTED, threadId: "t", runId: "r", timestamp: 1 })).toBe(false);
    expect(isTerminal({ type: AguiEventType.TEXT_MESSAGE_CHUNK, messageId: "m", role: "assistant", delta: "hi", timestamp: 1 })).toBe(false);
    expect(
      isTerminal({
        type: AguiEventType.CUSTOM,
        name: CODING_AGENT_CURSOR_EVENT,
        value: { seq: 1 },
        timestamp: 1,
      }),
    ).toBe(false);
  });

  it("deltaKey identifies concatenable deltas and returns compound key", () => {
    expect(deltaKey({ type: AguiEventType.TEXT_MESSAGE_CHUNK, messageId: "m1", role: "assistant", delta: "a", timestamp: 1 })).toBe(
      "TEXT_MESSAGE_CHUNK:m1",
    );
    expect(deltaKey({ type: AguiEventType.REASONING_MESSAGE_CHUNK, messageId: "r1", delta: "b", timestamp: 1 })).toBe(
      "REASONING_MESSAGE_CHUNK:r1",
    );
    expect(deltaKey({ type: AguiEventType.TOOL_CALL_ARGS, toolCallId: "t1", delta: "c", timestamp: 1 })).toBe(
      "TOOL_CALL_ARGS:t1",
    );
    // non-string delta
    expect(deltaKey({ type: AguiEventType.TEXT_MESSAGE_CHUNK, messageId: "m1", role: "assistant", delta: 123 as unknown as string, timestamp: 1 })).toBeNull();
    // missing messageId/toolCallId
    expect(deltaKey({ type: AguiEventType.TEXT_MESSAGE_CHUNK, messageId: undefined as unknown as string, role: "assistant", delta: "a", timestamp: 1 })).toBeNull();
    // structural events are not delta
    expect(deltaKey({ type: AguiEventType.TOOL_CALL_START, toolCallId: "t1", toolCallName: "bash", timestamp: 1 })).toBeNull();
    expect(deltaKey({ type: AguiEventType.RUN_FINISHED, threadId: "t", runId: "r", timestamp: 1 })).toBeNull();
    expect(deltaKey({ type: AguiEventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta: "hi", timestamp: 1 })).toBeNull();
  });

  it("trackOpen mutates OpenEventsState and terminal clears all", () => {
    const state = makeState();
    trackOpen({ type: AguiEventType.TOOL_CALL_START, toolCallId: "t1", toolCallName: "bash", parentMessageId: "m1", timestamp: 1 }, state);
    expect(state.openToolCalls.has("t1")).toBe(true);
    trackOpen({ type: AguiEventType.TOOL_CALL_START, toolCallId: "t2", toolCallName: "read", timestamp: 1 }, state);
    expect(state.openToolCalls.size).toBe(2);

    trackOpen({ type: AguiEventType.TOOL_CALL_END, toolCallId: "t1", timestamp: 1 }, state);
    expect(state.openToolCalls.has("t1")).toBe(false);
    expect(state.openToolCalls.has("t2")).toBe(true);

    trackOpen({ type: AguiEventType.STEP_STARTED, stepName: "tool:bash:t2", rawEvent: { toolCallId: "t2" }, timestamp: 1 }, state);
    expect(state.openSteps.has("tool:bash:t2")).toBe(true);

    trackOpen({ type: AguiEventType.STEP_FINISHED, stepName: "tool:bash:t2", rawEvent: { toolCallId: "t2" }, timestamp: 1 }, state);
    expect(state.openSteps.has("tool:bash:t2")).toBe(false);

    // Re-open then terminal clears
    trackOpen({ type: AguiEventType.TOOL_CALL_START, toolCallId: "t3", toolCallName: "bash", timestamp: 1 }, state);
    trackOpen({ type: AguiEventType.STEP_STARTED, stepName: "tool:bash:t3", rawEvent: {}, timestamp: 1 }, state);
    trackOpen({ type: AguiEventType.RUN_FINISHED, threadId: "t", runId: "r", timestamp: 1 }, state);
    expect(state.openToolCalls.size).toBe(0);
    expect(state.openSteps.size).toBe(0);

    // RUN_ERROR also clears
    trackOpen({ type: AguiEventType.TOOL_CALL_START, toolCallId: "t4", toolCallName: "bash", timestamp: 1 }, state);
    trackOpen({ type: AguiEventType.RUN_ERROR, threadId: "t", runId: "r", message: "boom", timestamp: 1 }, state);
    expect(state.openToolCalls.size).toBe(0);

    // Non-structural events leave state untouched
    trackOpen({ type: AguiEventType.CUSTOM, name: QUEUE_UPDATE_EVENT, value: { steering: [], followUp: [] }, timestamp: 1 }, state);
    expect(state.openToolCalls.size).toBe(0);
    expect(state.openSteps.size).toBe(0);
  });

  it("isSyncPoint returns true for Pi message_end and tool_execution_end", () => {
    expect(isSyncPoint({ type: "message_end" })).toBe(true);
    expect(isSyncPoint({ type: "tool_execution_end" })).toBe(true);
    expect(isSyncPoint({ type: "message_start" })).toBe(false);
    expect(isSyncPoint({ type: "tool_execution_start" })).toBe(false);
    // Agui events are not sync points
    expect(isSyncPoint({ type: AguiEventType.RUN_FINISHED })).toBe(false);
    expect(
      isSyncPoint({
        type: AguiEventType.TOOL_CALL_RESULT,
        messageId: "m",
        toolCallId: "t",
        role: "tool",
        content: "x",
        timestamp: 1,
      }),
    ).toBe(false);
  });

  it("custom event guards discriminate all five CUSTOM variants accurately", () => {
    const filesEvent: AguiEvent = {
      type: AguiEventType.CUSTOM,
      name: FILES_CHANGED_EVENT,
      value: { runId: "r1", files: [{ path: "a.ts", status: "modified" }] },
      timestamp: 1,
    };
    const cursorEvent: AguiEvent = {
      type: AguiEventType.CUSTOM,
      name: CODING_AGENT_CURSOR_EVENT,
      value: { seq: 5, epoch: "e1" },
      timestamp: 1,
    };
    const retryEvent: AguiEvent = {
      type: AguiEventType.CUSTOM,
      name: AUTO_RETRY_EVENT,
      value: { attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: "429" },
      timestamp: 1,
    };
    const queueEvent: AguiEvent = {
      type: AguiEventType.CUSTOM,
      name: QUEUE_UPDATE_EVENT,
      value: { steering: ["s"], followUp: ["f"] },
      timestamp: 1,
    };
    const commentThreadsEvent: AguiEvent = {
      type: AguiEventType.CUSTOM,
      name: CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT,
      value: {
        userMessageId: "u1",
        threads: [],
        activeTurnThreadIds: [],
      },
      timestamp: 1,
    };

    expect(isFilesChangedCustom(filesEvent)).toBe(true);
    expect(isCursorCustom(filesEvent)).toBe(false);
    expect(isAutoRetryCustom(filesEvent)).toBe(false);
    expect(isQueueUpdateCustom(filesEvent)).toBe(false);
    expect(isCommentThreadsTurnStartedCustom(filesEvent)).toBe(false);

    expect(isCursorCustom(cursorEvent)).toBe(true);
    expect(isFilesChangedCustom(cursorEvent)).toBe(false);

    expect(isAutoRetryCustom(retryEvent)).toBe(true);
    expect(isQueueUpdateCustom(retryEvent)).toBe(false);

    expect(isQueueUpdateCustom(queueEvent)).toBe(true);
    expect(isAutoRetryCustom(queueEvent)).toBe(false);

    expect(isCommentThreadsTurnStartedCustom(commentThreadsEvent)).toBe(true);
    expect(isFilesChangedCustom(commentThreadsEvent)).toBe(false);
    expect(isCursorCustom(commentThreadsEvent)).toBe(false);
    expect(isAutoRetryCustom(commentThreadsEvent)).toBe(false);
    expect(isQueueUpdateCustom(commentThreadsEvent)).toBe(false);

    // Non-custom not matched
    expect(
      isFilesChangedCustom({ type: AguiEventType.RUN_FINISHED, threadId: "t", runId: "r", timestamp: 1 }),
    ).toBe(false);
  });

  it("strict exhaustiveness: AguiEvent === KnownAguiEvent compiles with assertNever across every variant", () => {
    // Compile-time equivalence check between AguiEvent and KnownAguiEvent.
    type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
    const isExact: Exact<AguiEvent, KnownAguiEvent> = true;
    expect(isExact).toBe(true);

    function describeEvent(event: AguiEvent): string {
      switch (event.type) {
        case AguiEventType.RUN_STARTED:
          return "run_started";
        case AguiEventType.RUN_FINISHED:
          return "run_finished";
        case AguiEventType.RUN_ERROR:
          return `run_error:${event.message}`;
        case AguiEventType.MESSAGES_SNAPSHOT:
          return `snapshot:${event.messages.length}`;
        case AguiEventType.TEXT_MESSAGE_START:
          return `text_start:${event.messageId}`;
        case AguiEventType.TEXT_MESSAGE_CONTENT:
          return `text_content:${event.delta}`;
        case AguiEventType.TEXT_MESSAGE_END:
          return `text_end:${event.messageId}`;
        case AguiEventType.TEXT_MESSAGE_CHUNK:
          return `text:${event.delta}`;
        case AguiEventType.REASONING_MESSAGE_CHUNK:
          return `reasoning:${event.delta}`;
        case AguiEventType.TOOL_CALL_START:
          return `start:${event.toolCallId}`;
        case AguiEventType.TOOL_CALL_ARGS:
          return `args:${event.delta}`;
        case AguiEventType.TOOL_CALL_END:
          return `end:${event.toolCallId}`;
        case AguiEventType.TOOL_CALL_RESULT:
          return `result:${event.content}`;
        case AguiEventType.STEP_STARTED:
          return `step_started:${event.stepName}`;
        case AguiEventType.STEP_FINISHED:
          return `step_finished:${event.stepName}`;
        case AguiEventType.CUSTOM: {
          if (isFilesChangedCustom(event)) return `files_changed:${event.value.runId}`;
          if (isCursorCustom(event)) return `cursor:${event.value.seq}`;
          if (isAutoRetryCustom(event)) return `auto_retry:${event.value.attempt}`;
          if (isQueueUpdateCustom(event)) return `queue_update:${event.value.followUp.length}`;
          if (isCommentThreadsTurnStartedCustom(event)) {
            return `comment_threads_turn_started:${event.value.activeTurnThreadIds.length}`;
          }
          return assertNever(event);
        }
        default:
          return assertNever(event);
      }
    }

    const cases: AguiEvent[] = [
      { type: AguiEventType.RUN_STARTED, threadId: "t", runId: "r", timestamp: 1 },
      { type: AguiEventType.RUN_FINISHED, threadId: "t", runId: "r", timestamp: 1 },
      { type: AguiEventType.RUN_ERROR, threadId: "t", runId: "r", message: "e", timestamp: 1 },
      { type: AguiEventType.MESSAGES_SNAPSHOT, messages: [], timestamp: 1 },
      { type: AguiEventType.TEXT_MESSAGE_START, messageId: "u1", role: "user", timestamp: 1 },
      { type: AguiEventType.TEXT_MESSAGE_CONTENT, messageId: "u1", delta: "hi", timestamp: 1 },
      { type: AguiEventType.TEXT_MESSAGE_END, messageId: "u1", timestamp: 1 },
      { type: AguiEventType.TEXT_MESSAGE_CHUNK, messageId: "m", role: "assistant", delta: "hi", timestamp: 1 },
      { type: AguiEventType.REASONING_MESSAGE_CHUNK, messageId: "m-reason", delta: "think", timestamp: 1 },
      { type: AguiEventType.TOOL_CALL_START, toolCallId: "t1", toolCallName: "bash", timestamp: 1 },
      { type: AguiEventType.TOOL_CALL_ARGS, toolCallId: "t1", delta: "args", timestamp: 1 },
      { type: AguiEventType.TOOL_CALL_END, toolCallId: "t1", timestamp: 1 },
      { type: AguiEventType.TOOL_CALL_RESULT, messageId: "m", toolCallId: "t1", role: "tool", content: "ok", timestamp: 1 },
      { type: AguiEventType.STEP_STARTED, stepName: "tool:bash:t1", rawEvent: {}, timestamp: 1 },
      { type: AguiEventType.STEP_FINISHED, stepName: "tool:bash:t1", rawEvent: {}, timestamp: 1 },
      { type: AguiEventType.CUSTOM, name: FILES_CHANGED_EVENT, value: { runId: "r", files: [] }, timestamp: 1 },
      { type: AguiEventType.CUSTOM, name: CODING_AGENT_CURSOR_EVENT, value: { seq: 2 }, timestamp: 1 },
      {
        type: AguiEventType.CUSTOM,
        name: AUTO_RETRY_EVENT,
        value: { attempt: 1, maxAttempts: 3, delayMs: 500, errorMessage: "rate limit" },
        timestamp: 1,
      },
      {
        type: AguiEventType.CUSTOM,
        name: QUEUE_UPDATE_EVENT,
        value: { steering: [], followUp: ["next"] },
        timestamp: 1,
      },
      {
        type: AguiEventType.CUSTOM,
        name: CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT,
        value: {
          userMessageId: "u1",
          threads: [],
          activeTurnThreadIds: ["t1"],
        },
        timestamp: 1,
      },
    ];

    expect(cases.map(describeEvent)).toEqual([
      "run_started",
      "run_finished",
      "run_error:e",
      "snapshot:0",
      "text_start:u1",
      "text_content:hi",
      "text_end:u1",
      "text:hi",
      "reasoning:think",
      "start:t1",
      "args:args",
      "end:t1",
      "result:ok",
      "step_started:tool:bash:t1",
      "step_finished:tool:bash:t1",
      "files_changed:r",
      "cursor:2",
      "auto_retry:1",
      "queue_update:1",
      "comment_threads_turn_started:1",
    ]);
  });

  it("assertNever throws for unexpected value", () => {
    expect(() => assertNever("oops" as never)).toThrow();
  });
});
