/**
 * Central AG-UI vocabulary. Single source of truth for the closed event union
 * and the four dispersed knowledges owned here:
 *
 * - isTerminal
 * - deltaKey
 * - trackOpen + OpenEventsState
 * - isSyncPoint
 *
 * `AguiEvent` is strictly equal to the closed `KnownAguiEvent` union so
 * helpers and consumers get compile-time exhaustiveness via `assertNever`.
 */

export const AguiEventType = {
  RUN_STARTED: "RUN_STARTED",
  RUN_FINISHED: "RUN_FINISHED",
  RUN_ERROR: "RUN_ERROR",
  MESSAGES_SNAPSHOT: "MESSAGES_SNAPSHOT",
  TEXT_MESSAGE_START: "TEXT_MESSAGE_START",
  TEXT_MESSAGE_CONTENT: "TEXT_MESSAGE_CONTENT",
  TEXT_MESSAGE_END: "TEXT_MESSAGE_END",
  TEXT_MESSAGE_CHUNK: "TEXT_MESSAGE_CHUNK",
  REASONING_MESSAGE_CHUNK: "REASONING_MESSAGE_CHUNK",
  TOOL_CALL_START: "TOOL_CALL_START",
  TOOL_CALL_ARGS: "TOOL_CALL_ARGS",
  TOOL_CALL_END: "TOOL_CALL_END",
  TOOL_CALL_RESULT: "TOOL_CALL_RESULT",
  STEP_STARTED: "STEP_STARTED",
  STEP_FINISHED: "STEP_FINISHED",
  CUSTOM: "CUSTOM",
} as const;

export type AguiEventTypeValue = typeof AguiEventType[keyof typeof AguiEventType];

import type { CommentThread } from "../protocol";

export const FILES_CHANGED_EVENT = "coding_agent_files_changed" as const;
export const CODING_AGENT_CURSOR_EVENT = "coding_agent_cursor" as const;
export const AUTO_RETRY_EVENT = "coding_agent_auto_retry" as const;
export const QUEUE_UPDATE_EVENT = "coding_agent_queue_update" as const;
export const CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT =
  "coding_agent_comment_threads_turn_started" as const;

export interface AguiEventBase {
  timestamp: number;
}

export interface RunStartedEvent extends AguiEventBase {
  type: typeof AguiEventType.RUN_STARTED;
  threadId: string;
  runId: string;
}

export interface RunFinishedEvent extends AguiEventBase {
  type: typeof AguiEventType.RUN_FINISHED;
  threadId: string;
  runId: string;
}

export interface RunErrorEvent extends AguiEventBase {
  type: typeof AguiEventType.RUN_ERROR;
  threadId: string;
  runId: string;
  message: string;
}

export interface MessagesSnapshotEvent extends AguiEventBase {
  type: typeof AguiEventType.MESSAGES_SNAPSHOT;
  messages: unknown[];
}

export interface TextMessageStartEvent extends AguiEventBase {
  type: typeof AguiEventType.TEXT_MESSAGE_START;
  messageId: string;
  role: "assistant" | "user" | "system" | "developer";
  name?: string;
}

export interface TextMessageContentEvent extends AguiEventBase {
  type: typeof AguiEventType.TEXT_MESSAGE_CONTENT;
  messageId: string;
  delta: string;
}

export interface TextMessageEndEvent extends AguiEventBase {
  type: typeof AguiEventType.TEXT_MESSAGE_END;
  messageId: string;
}

export interface TextMessageChunkEvent extends AguiEventBase {
  type: typeof AguiEventType.TEXT_MESSAGE_CHUNK;
  messageId: string;
  role: "assistant";
  delta: string;
}

export interface ReasoningMessageChunkEvent extends AguiEventBase {
  type: typeof AguiEventType.REASONING_MESSAGE_CHUNK;
  messageId: string;
  delta: string;
}

export interface ToolCallStartEvent extends AguiEventBase {
  type: typeof AguiEventType.TOOL_CALL_START;
  toolCallId: string;
  toolCallName: string;
  parentMessageId?: string;
}

export interface ToolCallArgsEvent extends AguiEventBase {
  type: typeof AguiEventType.TOOL_CALL_ARGS;
  toolCallId: string;
  delta: string;
}

export interface ToolCallEndEvent extends AguiEventBase {
  type: typeof AguiEventType.TOOL_CALL_END;
  toolCallId: string;
}

export interface ToolCallResultEvent extends AguiEventBase {
  type: typeof AguiEventType.TOOL_CALL_RESULT;
  messageId: string;
  toolCallId: string;
  role: "tool";
  content: string;
}

export interface StepStartedEvent extends AguiEventBase {
  type: typeof AguiEventType.STEP_STARTED;
  stepName: string;
  rawEvent: unknown;
}

export interface StepFinishedEvent extends AguiEventBase {
  type: typeof AguiEventType.STEP_FINISHED;
  stepName: string;
  rawEvent: unknown;
}

export interface FilesChangedCustomEvent extends AguiEventBase {
  type: typeof AguiEventType.CUSTOM;
  name: typeof FILES_CHANGED_EVENT;
  value: {
    runId: string;
    assistantMessageId?: string;
    files: Array<{ path: string; status: string }>;
  };
}

export interface CursorCustomEvent extends AguiEventBase {
  type: typeof AguiEventType.CUSTOM;
  name: typeof CODING_AGENT_CURSOR_EVENT;
  value: { seq: number; epoch?: string; terminal?: boolean };
}

export interface AutoRetryCustomEvent extends AguiEventBase {
  type: typeof AguiEventType.CUSTOM;
  name: typeof AUTO_RETRY_EVENT;
  value: { attempt: number; maxAttempts: number; delayMs: number; errorMessage: string };
}

export interface QueueUpdateCustomEvent extends AguiEventBase {
  type: typeof AguiEventType.CUSTOM;
  name: typeof QUEUE_UPDATE_EVENT;
  value: { steering: string[]; followUp: string[] };
}

export interface CommentThreadsTurnStartedCustomEvent extends AguiEventBase {
  type: typeof AguiEventType.CUSTOM;
  name: typeof CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT;
  value: {
    userMessageId: string;
    threads: CommentThread[];
    activeTurnThreadIds: string[];
  };
}

export type KnownAguiEvent =
  | RunStartedEvent
  | RunFinishedEvent
  | RunErrorEvent
  | MessagesSnapshotEvent
  | TextMessageStartEvent
  | TextMessageContentEvent
  | TextMessageEndEvent
  | TextMessageChunkEvent
  | ReasoningMessageChunkEvent
  | ToolCallStartEvent
  | ToolCallArgsEvent
  | ToolCallEndEvent
  | ToolCallResultEvent
  | StepStartedEvent
  | StepFinishedEvent
  | FilesChangedCustomEvent
  | CursorCustomEvent
  | AutoRetryCustomEvent
  | QueueUpdateCustomEvent
  | CommentThreadsTurnStartedCustomEvent;

export type AguiEvent = KnownAguiEvent;

// ---------------------------------------------------------------------------
// Type-level check that AguiEventType keys coincide with the union's `type`.
// For CUSTOM, the union has five variants sharing the same discriminant value,
// so we check set inclusion rather than one-to-one.
// ---------------------------------------------------------------------------
type _AguiEventTypeCheck = AguiEventTypeValue extends KnownAguiEvent["type"]
  ? KnownAguiEvent["type"] extends AguiEventTypeValue
    ? true
    : never
  : never;
const _aguiEventTypeCheck: _AguiEventTypeCheck = true;
void _aguiEventTypeCheck;

// ---------------------------------------------------------------------------
// Guards for the typed CUSTOM variants
// ---------------------------------------------------------------------------
export function isFilesChangedCustom(event: AguiEvent): event is FilesChangedCustomEvent {
  return event.type === AguiEventType.CUSTOM && event.name === FILES_CHANGED_EVENT;
}

export function isCursorCustom(event: AguiEvent): event is CursorCustomEvent {
  return event.type === AguiEventType.CUSTOM && event.name === CODING_AGENT_CURSOR_EVENT;
}

export function isAutoRetryCustom(event: AguiEvent): event is AutoRetryCustomEvent {
  return event.type === AguiEventType.CUSTOM && event.name === AUTO_RETRY_EVENT;
}

export function isQueueUpdateCustom(event: AguiEvent): event is QueueUpdateCustomEvent {
  return event.type === AguiEventType.CUSTOM && event.name === QUEUE_UPDATE_EVENT;
}

export function isCommentThreadsTurnStartedCustom(
  event: AguiEvent,
): event is CommentThreadsTurnStartedCustomEvent {
  return (
    event.type === AguiEventType.CUSTOM &&
    event.name === CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT
  );
}

// ---------------------------------------------------------------------------
// Pure helpers — the four dispersed knowledges
// ---------------------------------------------------------------------------

export function isTerminal(event: AguiEvent): event is RunFinishedEvent | RunErrorEvent {
  return (
    event.type === AguiEventType.RUN_FINISHED ||
    event.type === AguiEventType.RUN_ERROR
  );
}

/**
 * Identifies a run of mergeable deltas: same event type plus same target
 * (message or tool call), with a string delta to concatenate. Anything else
 * (structural events, malformed deltas) breaks the run.
 */
export function deltaKey(event: AguiEvent): string | null {
  switch (event.type) {
    case AguiEventType.TEXT_MESSAGE_CHUNK:
    case AguiEventType.REASONING_MESSAGE_CHUNK:
      return typeof event.delta === "string" && typeof event.messageId === "string"
        ? `${event.type}:${event.messageId}`
        : null;
    case AguiEventType.TOOL_CALL_ARGS:
      return typeof event.delta === "string" && typeof event.toolCallId === "string"
        ? `${event.type}:${event.toolCallId}`
        : null;
    case AguiEventType.RUN_STARTED:
    case AguiEventType.RUN_FINISHED:
    case AguiEventType.RUN_ERROR:
    case AguiEventType.MESSAGES_SNAPSHOT:
    case AguiEventType.TEXT_MESSAGE_START:
    case AguiEventType.TEXT_MESSAGE_CONTENT:
    case AguiEventType.TEXT_MESSAGE_END:
    case AguiEventType.TOOL_CALL_START:
    case AguiEventType.TOOL_CALL_END:
    case AguiEventType.TOOL_CALL_RESULT:
    case AguiEventType.STEP_STARTED:
    case AguiEventType.STEP_FINISHED:
    case AguiEventType.CUSTOM:
      return null;
    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      return null;
    }
  }
}

export interface OpenEventsState {
  openToolCalls: Map<string, { toolCallName?: string; parentMessageId?: string }>;
  openSteps: Map<string, StepStartedEvent>;
}

/**
 * Pure state tracker — absorbs the machine formerly in reconnect-prelude.
 * Mutates `state` according to the event's open/close effect.
 * Non-structural events are explicit no-ops with compile-time exhaustiveness.
 */
export function trackOpen(event: AguiEvent, state: OpenEventsState): void {
  switch (event.type) {
    case AguiEventType.TOOL_CALL_START:
      if (event.toolCallId) {
        state.openToolCalls.set(event.toolCallId, {
          toolCallName: event.toolCallName,
          parentMessageId: event.parentMessageId,
        });
      }
      return;
    case AguiEventType.TOOL_CALL_END:
      if (event.toolCallId) state.openToolCalls.delete(event.toolCallId);
      return;
    case AguiEventType.STEP_STARTED:
      if (event.stepName) state.openSteps.set(event.stepName, event);
      return;
    case AguiEventType.STEP_FINISHED:
      if (event.stepName) state.openSteps.delete(event.stepName);
      return;
    case AguiEventType.RUN_FINISHED:
    case AguiEventType.RUN_ERROR:
      state.openToolCalls.clear();
      state.openSteps.clear();
      return;
    case AguiEventType.RUN_STARTED:
    case AguiEventType.MESSAGES_SNAPSHOT:
    case AguiEventType.TEXT_MESSAGE_START:
    case AguiEventType.TEXT_MESSAGE_CONTENT:
    case AguiEventType.TEXT_MESSAGE_END:
    case AguiEventType.TEXT_MESSAGE_CHUNK:
    case AguiEventType.REASONING_MESSAGE_CHUNK:
    case AguiEventType.TOOL_CALL_ARGS:
    case AguiEventType.TOOL_CALL_RESULT:
    case AguiEventType.CUSTOM:
      return;
    default: {
      const _exhaustive: never = event;
      void _exhaustive;
    }
  }
}

/**
 * Sync-point helper — absorbs the `message_end` / `tool_execution_end`
 * → `snapshotCursorSeq` knowledge formerly checked directly against Pi
 * event types in the turn runner and the collector.
 *
 * Takes a generic `{ type: string }` so it can be called with either a Pi
 * CodingAgentEvent or an AguiEvent; AguiEvents never match Pi sync types
 * and correctly return false (policy: leave Agui events untouched).
 */
export function isSyncPoint(event: { type: string }): boolean {
  return event.type === "message_end" || event.type === "tool_execution_end";
}

// Exhaustiveness helper for consumers.
export function assertNever(x: never): never {
  throw new Error(`Unexpected AguiEvent: ${JSON.stringify(x)}`);
}
