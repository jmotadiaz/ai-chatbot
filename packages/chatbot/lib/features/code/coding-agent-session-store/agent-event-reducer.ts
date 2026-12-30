import { EventType, type BaseEvent, type Message } from "@ag-ui/client";
import {
  isCommentThreadsTurnStartedCustom,
  isCursorCustom,
  type AguiEvent,
} from "coding-agent/agui/event";
import type { CommentThread } from "coding-agent/protocol";
import {
  pendingQueuesFromEvent,
} from "../pending-queues";
import {
  filesChangedFromEvent,
  pruneTurnFilesMap,
} from "../turn-files";
import type { SessionCursor } from "../types";
import type {
  AgentStatus,
  ControlState,
  PublicSnapshot,
} from "./types";

export interface CursorEvent {
  cursor: SessionCursor;
  terminal: boolean;
}

export interface AgentEventReduceResult {
  snapshotPatch?: Partial<PublicSnapshot>;
  controlPatch?: Partial<ControlState>;
  defer?: boolean;
}

export type AgentEventReducer = (
  event: BaseEvent,
  snapshot: PublicSnapshot,
  control: ControlState,
) => AgentEventReduceResult;

export function statusFromEvent(
  event: BaseEvent,
  current: AgentStatus,
): AgentStatus {
  switch (event.type) {
    case EventType.STEP_STARTED: {
      const name = (event as { stepName?: string }).stepName ?? "step";
      return { kind: "step_running", stepName: name };
    }
    case EventType.STEP_FINISHED:
      return { kind: "thinking" };
    case EventType.REASONING_START:
    case EventType.REASONING_MESSAGE_START:
      return { kind: "thinking" };
    case EventType.TEXT_MESSAGE_START:
    case EventType.TEXT_MESSAGE_CONTENT:
      return { kind: "writing" };
    case EventType.TOOL_CALL_START: {
      const e = event as { toolCallName?: string; toolCallId?: string };
      return {
        kind: "tool_calling",
        toolName: e.toolCallName ?? "tool",
        toolCallId: e.toolCallId,
      };
    }
    case EventType.TOOL_CALL_END:
    case EventType.TOOL_CALL_RESULT:
      return { kind: "thinking" };
    case EventType.TEXT_MESSAGE_END:
      return current;
    case EventType.RUN_FINISHED:
    case EventType.RUN_ERROR:
      return { kind: "idle" };
    default:
      return current;
  }
}

export function cursorFromEvent(event: BaseEvent): CursorEvent | null {
  const aguiEvent = event as unknown as AguiEvent;
  if (!isCursorCustom(aguiEvent)) return null;
  const value = aguiEvent.value;
  if (!value || typeof value !== "object") return null;
  const { epoch, seq, terminal } = value;
  return typeof epoch === "string" && typeof seq === "number"
    ? { cursor: { epoch, seq }, terminal: terminal === true }
    : null;
}

function uniqueStrings(values: readonly unknown[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values ?? []) {
    if (typeof value === "string" && value.length > 0 && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function sortMessages(messages: CommentThread["messages"]): CommentThread["messages"] {
  return [...messages].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Idempotent merge for `coding_agent_comment_threads_turn_started`: replaying
 * the same (or an older) event must never duplicate messages, drop newer live
 * replies already present in the snapshot, or regress a newer resolution.
 *
 * A turn event that introduces new user messages is authoritative for that
 * Turn's reopen (`resolved: false`). A replayed older event with only messages
 * already known keeps the local resolution flag.
 */
function mergeCommentThreads(
  existing: readonly CommentThread[],
  incoming: readonly CommentThread[],
): readonly CommentThread[] {
  if (incoming.length === 0) return existing;
  let changed = false;
  const next = [...existing];
  const indexById = new Map(existing.map((thread, index) => [thread.id, index]));

  for (const incomingThread of incoming) {
    const existingIndex = indexById.get(incomingThread.id);
    if (existingIndex === undefined) {
      indexById.set(incomingThread.id, next.length);
      next.push(incomingThread);
      changed = true;
      continue;
    }
    const prev = next[existingIndex]!;
    const prevMessageIds = new Set(prev.messages.map((m) => m.id));
    const hasNewMessages = incomingThread.messages.some(
      (message) => !prevMessageIds.has(message.id),
    );
    const messages = hasNewMessages
      ? sortMessages([
          ...prev.messages,
          ...incomingThread.messages.filter((m) => !prevMessageIds.has(m.id)),
        ])
      : prev.messages;
    const resolved = hasNewMessages
      ? incomingThread.resolved
      : prev.resolved;
    if (messages !== prev.messages || resolved !== prev.resolved) {
      next[existingIndex] = {
        ...prev,
        // Anchor is immutable for the life of the thread.
        anchor: prev.anchor,
        messages,
        resolved,
      };
      changed = true;
    }
  }
  return changed ? next : existing;
}

/**
 * Derive each thread's owning Turn user message id from its latest user
 * message. Used for snapshot hydration and as the fallback when a live event
 * has not populated the map yet.
 */
export function deriveCommentTurnUserMessageIdByThreadId(
  threads: readonly CommentThread[],
): Readonly<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const thread of threads) {
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index];
      if (message?.author === "user" && message.userMessageId) {
        map[thread.id] = message.userMessageId;
        break;
      }
    }
  }
  return map;
}

/** Tool call ids whose projected `tool` message carries `isError: true`. */
export function toolErrorsFromMessages(
  messages: readonly Message[],
): ReadonlyMap<string, true> {
  const errors = new Map<string, true>();
  for (const message of messages) {
    if (message.role !== "tool") continue;
    if ((message as Message & { isError?: unknown }).isError !== true) continue;
    const toolCallId = (message as Message & { toolCallId?: unknown }).toolCallId;
    if (typeof toolCallId === "string" && toolCallId.length > 0) {
      errors.set(toolCallId, true);
    }
  }
  return errors;
}

/** Union existing tool errors with those marked on snapshot tool messages. */
export function mergeToolErrorsFromMessages(
  existing: ReadonlyMap<string, true>,
  messages: readonly Message[],
): ReadonlyMap<string, true> {
  const fromMessages = toolErrorsFromMessages(messages);
  if (fromMessages.size === 0) return existing;
  let changed = false;
  for (const id of fromMessages.keys()) {
    if (!existing.has(id)) {
      changed = true;
      break;
    }
  }
  if (!changed) return existing;
  const merged = new Map(existing);
  for (const id of fromMessages.keys()) merged.set(id, true);
  return merged;
}

export interface CommentThreadsTurnStarted {
  userMessageId: string;
  threads: readonly CommentThread[];
  activeTurnThreadIds: readonly string[];
}

export function commentThreadsTurnStartedFromEvent(
  event: BaseEvent,
): CommentThreadsTurnStarted | null {
  const aguiEvent = event as unknown as AguiEvent;
  if (!isCommentThreadsTurnStartedCustom(aguiEvent)) return null;
  const value = aguiEvent.value;
  if (!value || typeof value !== "object") return null;
  return {
    userMessageId: typeof value.userMessageId === "string" ? value.userMessageId : "",
    threads: Array.isArray(value.threads) ? value.threads : [],
    activeTurnThreadIds: Array.isArray(value.activeTurnThreadIds)
      ? value.activeTurnThreadIds
      : [],
  };
}

function lastAssistantMessageId(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") return messages[index]?.id;
  }
  return undefined;
}

/**
 * Pure event → state patch reducer for the Coding Agent session store. It
 * knows nothing about the transport, React, tracing or page listeners: the
 * wiring filters local-abort errors, writes traces, applies these patches and
 * notifies listeners only when `snapshotPatch` is present. A control-only
 * event (for example a cursor update) therefore produces zero renders.
 */
export function reduceAgentEvent(
  event: BaseEvent,
  snapshot: PublicSnapshot,
  control: ControlState,
): AgentEventReduceResult {
  const snapshotPatch: Partial<PublicSnapshot> = {};
  const controlPatch: Partial<ControlState> = {};
  let effectiveControl: ControlState = control;
  let hasSnapshotPatch = false;
  let hasControlPatch = false;
  let forceSync = false;

  const patchSnapshot = (patch: Partial<PublicSnapshot>) => {
    Object.assign(snapshotPatch, patch);
    hasSnapshotPatch = true;
  };

  const patchControl = (patch: Partial<ControlState>) => {
    Object.assign(controlPatch, patch);
    effectiveControl = { ...effectiveControl, ...patch };
    hasControlPatch = true;
  };

  // --- Cursor (control-only unless the event also changes public state) ---
  const cursor = cursorFromEvent(event);
  if (cursor) {
    if (cursor.terminal) {
      patchControl({ pendingTerminalCursor: cursor.cursor });
    } else {
      patchControl({ cursor: cursor.cursor });
    }
  }

  // --- Raw pending queues (CUSTOM queue-update) ---
  const queues = pendingQueuesFromEvent(event);
  if (queues !== undefined) {
    patchSnapshot({ pendingQueues: queues });
    forceSync = true;
  }

  // --- Comment threads turn started (CUSTOM, idempotent on replay) ---
  const turnStarted = commentThreadsTurnStartedFromEvent(event);
  if (turnStarted) {
    const activeTurnThreadIds = uniqueStrings(turnStarted.activeTurnThreadIds);
    const turnMap = {
      ...snapshot.commentTurnUserMessageIdByThreadId,
    };
    if (turnStarted.userMessageId) {
      const activeIds = new Set(activeTurnThreadIds);
      for (const thread of turnStarted.threads) {
        if (activeIds.has(thread.id)) {
          turnMap[thread.id] = turnStarted.userMessageId;
        }
      }
      for (const threadId of activeTurnThreadIds) {
        turnMap[threadId] = turnStarted.userMessageId;
      }
    }
    patchSnapshot({
      commentThreads: mergeCommentThreads(
        snapshot.commentThreads,
        turnStarted.threads,
      ),
      activeTurnThreadIds,
      commentTurnUserMessageIdByThreadId: turnMap,
    });
    forceSync = true;
  }

  // --- Per-turn changed files (CUSTOM files-changed) ---
  const changed = filesChangedFromEvent(event);
  if (changed && changed.files.length > 0) {
    // Anchor to the worker's explicit `assistantMessageId` so live events and
    // persisted `custom("turn_files")` entries agree identically; fall back to
    // the last assistant message during rollout against older workers.
    const anchorId =
      changed.assistantMessageId ?? lastAssistantMessageId(snapshot.messages);
    if (anchorId) {
      const turnFiles = new Map(snapshot.turnFiles);
      turnFiles.set(anchorId, changed.files);
      patchSnapshot({ turnFiles });
    }
    forceSync = true;
  }

  // --- Run start (specific callback + onEvent both route here) ---
  if (event.type === EventType.RUN_STARTED) {
    patchControl({ shouldReconnect: true });
    patchSnapshot({
      isRunning: true,
      error: null,
      // toolCallIds are unique across Turns: keep accumulated errors so a
      // rejected call from an earlier Turn never resurrects as a valid reply.
      toolTimings: new Map(),
    });
    forceSync = true;
  }

  // --- Terminal events ---
  if (event.type === EventType.RUN_FINISHED || event.type === EventType.RUN_ERROR) {
    const terminalCursor = effectiveControl.pendingTerminalCursor;
    patchControl({ shouldReconnect: false, pendingOptimisticId: null });
    if (terminalCursor) {
      patchControl({ cursor: terminalCursor, pendingTerminalCursor: null });
    }
    if (event.type === EventType.RUN_ERROR) {
      const message = (event as { message?: unknown }).message;
      patchSnapshot({
        isRunning: false,
        status: { kind: "idle" },
        activeTurnThreadIds: [],
        error:
          typeof message === "string" && message.length > 0
            ? message
            : "Turn failed",
      });
    } else {
      patchSnapshot({
        isRunning: false,
        status: { kind: "idle" },
        activeTurnThreadIds: [],
      });
    }
    forceSync = true;
  }

  // --- Messages snapshot (ADR 0019 optimistic id binding + turnFiles prune) ---
  if (event.type === EventType.MESSAGES_SNAPSHOT) {
    const messages =
      (event as { messages?: Message[] }).messages ?? [];
    const pendingOptimisticId = effectiveControl.pendingOptimisticId;
    patchControl({ pendingOptimisticId: null });
    const lastMessage = messages[messages.length - 1];
    const boundMessageId =
      pendingOptimisticId &&
      lastMessage?.role === "user" &&
      lastMessage.id &&
      lastMessage.id !== pendingOptimisticId
        ? lastMessage.id
        : null;
    const survivingIds = new Set(messages.map((message) => message.id));
    let renderKeyByMessageId = snapshot.renderKeyByMessageId;
    if (boundMessageId && pendingOptimisticId) {
      const next = new Map(snapshot.renderKeyByMessageId);
      next.set(boundMessageId, pendingOptimisticId);
      renderKeyByMessageId = next;
    }
    patchSnapshot({
      messages: [...messages],
      renderKeyByMessageId,
      turnFiles: pruneTurnFilesMap(snapshot.turnFiles, survivingIds),
      toolErrors: mergeToolErrorsFromMessages(snapshot.toolErrors, messages),
      error: null,
    });
    forceSync = true;
  }

  // --- Status ---
  const nextStatus = statusFromEvent(event, snapshot.status);
  if (nextStatus !== snapshot.status) {
    patchSnapshot({ status: nextStatus });
  }

  // --- Tool timings and errors ---
  if (event.type === EventType.TOOL_CALL_RESULT) {
    const result = event as {
      isError?: boolean;
      rawEvent?: { isError?: boolean };
    };
    const id = (event as { toolCallId?: string }).toolCallId;
    if (id && (result.isError === true || result.rawEvent?.isError === true)) {
      const errors = new Map(snapshot.toolErrors);
      if (!errors.has(id)) {
        errors.set(id, true);
        patchSnapshot({ toolErrors: errors });
      }
    }
  }
  if (
    event.type === EventType.STEP_STARTED ||
    event.type === EventType.STEP_FINISHED
  ) {
    const raw = (
      event as {
        rawEvent?: { toolCallId?: string; isError?: boolean };
        timestamp?: number;
      }
    ).rawEvent;
    const ts = (event as { timestamp?: number }).timestamp;
    const id = raw?.toolCallId;
    if (id) {
      const timings = new Map(snapshot.toolTimings);
      const existing = timings.get(id);
      if (event.type === EventType.STEP_STARTED) {
        timings.set(id, {
          startedAt: ts ?? Date.now(),
          finishedAt: existing?.finishedAt,
        });
      } else if (existing) {
        timings.set(id, {
          startedAt: existing.startedAt,
          finishedAt: ts ?? Date.now(),
        });
      } else {
        timings.set(id, {
          startedAt: ts ?? Date.now(),
          finishedAt: ts ?? Date.now(),
        });
      }
      patchSnapshot({ toolTimings: timings });
    }
    if (
      event.type === EventType.STEP_FINISHED &&
      raw?.toolCallId &&
      raw.isError === true
    ) {
      const errors = new Map(snapshot.toolErrors);
      errors.set(raw.toolCallId, true);
      patchSnapshot({ toolErrors: errors });
    }
  }

  const result: AgentEventReduceResult = {};
  if (hasSnapshotPatch) {
    result.snapshotPatch = snapshotPatch;
    // High-frequency streaming updates are deferred to the next frame; run
    // lifecycle transitions, snapshots and custom metadata notify synchronously.
    result.defer = !forceSync;
  }
  if (hasControlPatch) result.controlPatch = controlPatch;
  return result;
}
