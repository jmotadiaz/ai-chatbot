"use client";

import { useEffect, useMemo, useCallback, useSyncExternalStore, useRef } from "react";
import {
  EventType,
  type BaseEvent,
  type InputContent,
  type Message,
} from "@ag-ui/client";
import { isCursorCustom, type AguiEvent } from "coding-agent/agui/event";
import type { ThinkingLevel } from "@/lib/features/foundation-model/config";
import { ConnectableHttpAgent } from "@/lib/features/code/connectable-http-agent";
import { writeClientTrace } from "@/lib/features/code/client-trace";
import { groupItems } from "@/lib/features/code/group-items";
import { contentAttachmentCounts, contentTextLength } from "@/lib/features/code/attachments";
import {
  filesChangedFromEvent,
  pruneTurnFilesMap,
  turnFilesMapFromRecord,
  type TurnFilesMap,
} from "@/lib/features/code/turn-files";
import type {
  AgentItem,
  SessionCursor,
  SessionSnapshot,
} from "@/lib/features/code/types";
import {
  emptyPendingQueues,
  pendingChipText,
  pendingQueuesFromEvent,
  pendingQueuesOf,
  type PendingQueues,
} from "@/lib/features/code/pending-queues";

export type { SessionCursor, SessionSnapshot };

export type AgentStatus =
  | { kind: "idle" }
  | { kind: "thinking" }
  | { kind: "writing" }
  | { kind: "tool_calling"; toolName: string; toolCallId?: string }
  | { kind: "step_running"; stepName: string };

export interface UseCodingAgentArgs {
  project: string;
  sessionId: string;
  modelId: string;
  /**
   * Reasoning level to apply to this turn. Like the model, it is lazy: it
   * travels with the prompt and the worker applies it before the run. Null
   * (level not resolved yet) leaves the choice to the server's catalog default.
   */
  thinkingLevel?: ThinkingLevel | null;
  /** Set for subagent sub-sessions: the parent app session id (access guard). */
  parentSessionId?: string;
  /**
   * Snapshot fetched during the server render. It is the exact payload the
   * `/snapshot` route serves, produced by the same worker RPC, so seeding from
   * it introduces no second source of truth: the worker still decides both the
   * messages and the cursor they correspond to, and AG-UI events still reach
   * the store through the single `agent.subscribe` path.
   *
   * When present the hook skips its own initial fetch and resumes straight
   * from the seeded cursor. Everything the worker emitted between the server
   * render and that connect is replayed by the existing `afterSeq` protocol,
   * so the seed being a few hundred milliseconds old is not a correctness
   * problem. Null (worker unreachable at render time) falls back to the
   * client-side fetch, which surfaces the failure the way it always has.
   */
  initialSnapshot?: SessionSnapshot | null;
}

export interface SendMessageOptions {
  /**
   * Message Edit (ADR 0015): id of the user Message being rewritten. The
   * client drops it and everything after it before sending, and the worker
   * rewinds the Pi session to just before that Message before prompting.
   */
  branchFromMessageId?: string;
}

export interface UseCodingAgentResult {
  messages: Message[];
  items: AgentItem[];
  /**
   * Ephemeral React key overrides for user messages whose optimistic id was
   * reconciled to the worker's persisted UUID via `MESSAGES_SNAPSHOT`.
   * Keyed by persisted `message.id` -> initial `optimistic-...` key so
   * `AgentConversation` keeps the bubble mounted without re-running its
   * entrance animation.
   */
  renderKeyByMessageId: ReadonlyMap<string, string>;
  toolErrors: ReadonlyMap<string, true>;
  /** Per-turn changed files, keyed by the turn's last assistant message id. */
  turnFiles: TurnFilesMap;
  isRunning: boolean;
  isLoading: boolean;
  /**
   * Send `content`. Resolves true when the worker accepted it (a fresh turn
   * opened idle, or plain text queued mid-turn) and false when it was
   * rejected with the reason already in the banner — the caller keeps its
   * draft on false instead of clearing the composer.
   */
  sendMessage: (
    content: string | InputContent[],
    options?: SendMessageOptions,
  ) => Promise<boolean>;
  /**
   * The worker's two pending queues, stored raw: the queue-update event and
   * `snapshot.pending` feed this one value, and each surface derives what it
   * shows from it (no second source, no reconciliation).
   */
  pendingQueues: PendingQueues;
  /** Enqueue `text` for end-of-turn delivery; rejects (text preserved by caller) on failure. */
  enqueueFollowUp: (text: string) => Promise<void>;
  /** Discard the pending queue without executing; rejects on failure. */
  clearQueue: () => Promise<void>;
  /** Promote `text` to steering (clear-then-enqueue, exactly once); rejects on failure. */
  promoteToSteering: (text: string) => Promise<void>;
  status: AgentStatus;
  error: string | null;
  /**
   * Abort the active turn. Drains the worker queue as part of the abort
   * and resolves with the drained text (if any) so the caller can restore
   * it to the textarea as an editable draft — never auto-reenqueued, never
   * executed. Resolves null when nothing was pending or the abort failed
   * (the error then surfaces in the banner).
   */
  cancel: () => Promise<string | null>;
}

interface CursorEvent {
  cursor: SessionCursor;
  terminal: boolean;
}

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

function getEventRunId(event: BaseEvent): string | undefined {
  return (event as { runId?: string }).runId;
}

function summarizeClientEvent(event: BaseEvent): Record<string, unknown> {
  switch (event.type) {
    case EventType.MESSAGES_SNAPSHOT:
      return {
        type: event.type,
        messageCount: ((event as { messages?: Message[] }).messages ?? []).length,
      };
    case EventType.STEP_FINISHED:
      return {
        type: event.type,
        stepName: (event as { stepName?: string }).stepName,
      };
    case EventType.RUN_ERROR:
      return {
        type: event.type,
        message: (event as { message?: string }).message,
      };
    default:
      return { type: event.type };
  }
}

function shouldTraceClientEvent(event: BaseEvent): boolean {
  return (
    event.type === EventType.RUN_STARTED ||
    event.type === EventType.MESSAGES_SNAPSHOT ||
    event.type === EventType.STEP_FINISHED ||
    event.type === EventType.RUN_FINISHED ||
    event.type === EventType.RUN_ERROR
  );
}

function cursorFromEvent(event: BaseEvent): CursorEvent | null {
  const aguiEvent = event as unknown as AguiEvent;
  if (!isCursorCustom(aguiEvent)) return null;
  const value = aguiEvent.value;
  if (!value || typeof value !== "object") return null;
  const { epoch, seq, terminal } = value;
  return typeof epoch === "string" && typeof seq === "number"
    ? { cursor: { epoch, seq }, terminal: terminal === true }
    : null;
}

/**
 * Shared POST for the three queue operations (follow-up, clear, steer).
 * Clears the banner first; on failure the banner shows the precise reason
 * and the function rejects so the caller keeps its draft (ticket 04).
 *
 * Non-2xx answers carry the worker's own message as the body (the BFF
 * queue routes map worker failures to status + verbatim message): it is
 * surfaced as-is — the 409 single-pending conflict, the plain-text-only
 * rejection — never wrapped in a generic status line (US8/US18). Only an
 * empty body falls back to `action: status`. A dead worker names itself
 * instead of surfacing the bare fetch error.
 */
async function postQueue(
  store: { update: (u: () => { error: string | null }) => void },
  path: string,
  body: unknown,
  action: string,
): Promise<void> {
  store.update(() => ({ error: null }));
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? `${action}: worker unreachable (${err.message})`
        : `${action}: worker unreachable`;
    store.update(() => ({ error: message }));
    throw err instanceof Error ? err : new Error(message);
  }
  if (!response.ok) {
    const detail = await response
      .text()
      .then((text) => text.trim(), () => "");
    const message = detail || `${action}: ${response.status}`;
    store.update(() => ({ error: message }));
    throw new Error(message);
  }
}

/**
 * Queueable plain text for a mid-turn send. Attachments never travel with
 * queue operations (plain text v1): null tells the caller to surface a
 * visible error instead of enqueueing something the worker would reject
 * late with a cryptic error. Skill/prompt commands stay in the text here
 * and are rejected worker-side with a precise message.
 */
function queueablePlainText(content: string | InputContent[]): string | null {
  if (typeof content === "string") return content;
  const { imageCount, documentCount } = contentAttachmentCounts(content);
  if (imageCount > 0 || documentCount > 0) return null;
  return content
    .filter((part) => part.type === "text")
    .map((part) => (part as { text?: string }).text ?? "")
    .join("\n");
}

/**
 * On reconnect the worker re-opens tool calls cut by the cursor with a
 * synthetic TOOL_CALL_START. The AG-UI verifier needs it, but the default
 * apply would push a second toolCalls entry with the same id onto the
 * assistant message the client already has — suppress the message mutation
 * (stopPropagation) when the tool call is already present.
 */
export function isDuplicateToolCallStart(
  messages: readonly Message[],
  event: BaseEvent,
): boolean {
  const toolCallId = (event as { toolCallId?: string }).toolCallId;
  if (!toolCallId) return false;
  return messages.some((message) =>
    (message as { toolCalls?: { id?: string }[] }).toolCalls?.some(
      (toolCall) => toolCall.id === toolCallId,
    ),
  );
}

function isCursorResetError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    (err as { status?: unknown }).status === 409
  ) || (
    err instanceof Error && err.message.includes("Cursor reset required")
  );
}

function isAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const name = err.name.toLowerCase();
  const msg = err.message.toLowerCase();
  return name === "aborterror" || /aborted|fetch is aborted/.test(msg);
}

// When we abort our own fetch (cut-on-hide, unmount), @ag-ui/client does not
// reject the run promise: it converts the AbortError into an in-band RUN_ERROR
// event with code "abort" and completes the stream. Only locally aborted
// requests carry that code — the worker never stamps `code` on its RUN_ERROR
// events — so this cleanly separates a deliberate cut from a genuine failure.
function isLocalAbortRunError(event: BaseEvent): boolean {
  return (
    event.type === EventType.RUN_ERROR &&
    (event as { code?: string }).code === "abort"
  );
}

const MAX_CONNECT_ATTEMPTS = 4; // 1 initial + 3 retries
const CONNECT_BACKOFF_MS = [300, 600, 1200]; // delay before retry attempts 1, 2, 3

export function useCodingAgent({
  project,
  sessionId,
  modelId,
  thinkingLevel,
  parentSessionId,
  initialSnapshot,
}: UseCodingAgentArgs): UseCodingAgentResult {
  const cursorRef = useRef<SessionCursor | null>(null);
  const pendingTerminalCursorRef = useRef<SessionCursor | null>(null);
  const shouldReconnectRef = useRef(false);
  const pendingOptimisticIdRef = useRef<string | null>(null);

  // The agent and the resume state are seeded together, keyed on sessionId, so
  // the messages the agent starts with and the cursor they resume from always
  // come from one and the same snapshot. Holding the seed on the ref (rather
  // than reading the prop later) also keeps the store memo and the connect
  // effect from re-seeding if the prop's identity changes across renders.
  const agentRef = useRef<{
    sessionId: string;
    agent: ConnectableHttpAgent;
    seed: SessionSnapshot | null;
  } | null>(null);
  if (agentRef.current === null || agentRef.current.sessionId !== sessionId) {
    const seed = initialSnapshot ?? null;
    agentRef.current = {
      sessionId,
      agent: new ConnectableHttpAgent({
        runUrl: "/api/agent/code",
        connectUrl: "/api/agent/code/connect",
        threadId: sessionId,
        initialMessages: seed?.messages ?? [],
      }),
      seed,
    };
    cursorRef.current = seed?.cursor ?? null;
    pendingTerminalCursorRef.current = null;
    shouldReconnectRef.current = seed?.running ?? false;
    pendingOptimisticIdRef.current = null;
  }
  const agent = agentRef.current.agent;

  const store = useMemo(() => {
    const currentAgent = agentRef.current?.agent;
    if (!currentAgent) {
      throw new Error("HttpAgent not initialized");
    }
    const seed = agentRef.current?.seed ?? null;

    // The server render and the first client render must agree, so both start
    // from this one object — including `turnFiles`, which is persisted in the
    // Pi session and delivered inside `SessionSnapshot`.
    const seeded = {
      // Copied, not aliased: React may hold this object as the server snapshot
      // across renders, and the agent mutates its own array as messages arrive.
      messages: [...currentAgent.messages],
      isRunning: seed?.running ?? currentAgent.isRunning,
      isLoading: seed === null,
      status: (seed?.running
        ? { kind: "thinking" }
        : { kind: "idle" }) as AgentStatus,
      error: null as string | null,
      renderKeyByMessageId: new Map<string, string>() as ReadonlyMap<string, string>,
      toolErrors: new Map<string, true>() as ReadonlyMap<string, true>,
      toolTimings: new Map<
        string,
        { startedAt: number; finishedAt?: number }
      >(),
      turnFiles: turnFilesMapFromRecord(seed?.turnFiles),
      // Rehydration (ticket 04): a reload with an armed message restores
      // the chip straight from the snapshot — no queue-update needed first.
      // Queue-update events keep it in sync from here on.
      pendingQueues: pendingQueuesOf(seed?.pending),
    };

    let snapshot = seeded;

    // `update` reassigns `snapshot` rather than mutating it, so keeping the
    // initial object here keeps getServerSnapshot stable for React while the
    // live snapshot moves on.
    const serverSnapshot = seeded;

    const listeners = new Set<() => void>();
    const emit = () => listeners.forEach((l) => l());

    // During reasoning bursts the worker streams ~100 chunks/s, and every one
    // of them lands here. Notifying React per chunk re-runs groupItems over
    // the whole history and re-renders the conversation, so the cost grows
    // with the session. Coalesce notifications into one per frame instead.
    // The snapshot itself is always updated synchronously, so getSnapshot
    // never lags behind the stream and useSyncExternalStore cannot tear.
    let scheduledEmit: number | null = null;

    const cancelScheduledEmit = () => {
      if (scheduledEmit === null) return;
      cancelAnimationFrame(scheduledEmit);
      scheduledEmit = null;
    };

    const scheduleEmit = () => {
      if (scheduledEmit !== null) return;
      if (typeof requestAnimationFrame !== "function") {
        emit();
        return;
      }
      scheduledEmit = requestAnimationFrame(() => {
        scheduledEmit = null;
        emit();
      });
    };

    // `defer` is opt-in: only the high-frequency streaming paths use it, so
    // lifecycle transitions (run start/finish/error, snapshots) still notify
    // synchronously and settle the UI immediately.
    const update = (
      u: (prev: typeof snapshot) => Partial<typeof snapshot>,
      options?: { defer?: boolean },
    ) => {
      snapshot = { ...snapshot, ...u(snapshot) };
      if (options?.defer) {
        scheduleEmit();
        return;
      }
      cancelScheduledEmit();
      emit();
    };

    let subscription: { unsubscribe: () => void } | null = null;
    let currentTraceRunId: string | null = null;

    return {
      subscribe(listener: () => void) {
        listeners.add(listener);
        if (listeners.size === 1) {
          subscription = currentAgent.subscribe({
            onRunStartedEvent: () => {
              shouldReconnectRef.current = true;
              update(() => ({
                isRunning: true,
                error: null,
                toolErrors: new Map(),
                toolTimings: new Map(),
              }));
            },
            onToolCallStartEvent: ({ event, messages }) => {
              if (isDuplicateToolCallStart(messages, event)) {
                return { stopPropagation: true };
              }
              return undefined;
            },
            onEvent: ({ event }) => {
              if (isLocalAbortRunError(event)) {
                // Not a real terminal event: the run is still active on the
                // worker. Leave shouldReconnectRef/status/cursor untouched so
                // the next visibility:visible can resume it, but clear any
                // pending optimistic id so a later snapshot cannot cross-bind.
                pendingOptimisticIdRef.current = null;
                writeClientTrace({
                  runId: getEventRunId(event) ?? currentTraceRunId ?? sessionId,
                  sessionId,
                  eventName: "client.run_error.abort_ignored",
                  payload: {
                    message: (event as { message?: string }).message,
                  },
                });
                return;
              }
              const cursor = cursorFromEvent(event);
              if (cursor) {
                if (cursor.terminal) {
                  pendingTerminalCursorRef.current = cursor.cursor;
                } else {
                  cursorRef.current = cursor.cursor;
                }
              }
              const queues = pendingQueuesFromEvent(event);
              if (queues !== undefined) {
                update(() => ({ pendingQueues: queues }));
              }
              const changed = filesChangedFromEvent(event);
              if (changed && changed.files.length > 0) {
                // Anchor to the worker's explicit `assistantMessageId` so live
                // events and persisted `custom("turn_files")` entries agree
                // identically; fall back to the last assistant message during
                // rollout against older workers.
                const anchorId =
                  changed.assistantMessageId ??
                  [...currentAgent.messages]
                    .reverse()
                    .find((m) => m.role === "assistant")?.id;
                if (anchorId) {
                  update((prev) => {
                    const turnFiles = new Map(prev.turnFiles);
                    turnFiles.set(anchorId, changed.files);
                    return { turnFiles };
                  });
                }
              }
              if (
                event.type === EventType.RUN_FINISHED ||
                event.type === EventType.RUN_ERROR
              ) {
                if (pendingTerminalCursorRef.current) {
                  cursorRef.current = pendingTerminalCursorRef.current;
                  pendingTerminalCursorRef.current = null;
                }
                shouldReconnectRef.current = false;
                if (event.type === EventType.RUN_ERROR) {
                  pendingOptimisticIdRef.current = null;
                  // A failed turn ends the run with a defined, visible
                  // state (ticket 04): the spinner stops, the failure shows
                  // in the banner, and the chip is left exactly as the last
                  // queue-update left it — still armed, never auto-drained,
                  // with no reconnect storm behind it. In-band RUN_ERROR
                  // never reaches onRunFailed (transport errors only), so
                  // without this isRunning would stick at true forever.
                  const message = (event as { message?: unknown }).message;
                  update(() => ({
                    isRunning: false,
                    status: { kind: "idle" } as AgentStatus,
                    error:
                      typeof message === "string" && message.length > 0
                        ? message
                        : "Turn failed",
                  }));
                }
              }
              const eventRunId = getEventRunId(event);
              if (eventRunId) currentTraceRunId = eventRunId;
              if (shouldTraceClientEvent(event)) {
                writeClientTrace({
                  runId: eventRunId ?? currentTraceRunId ?? sessionId,
                  sessionId,
                  eventName: `client.event.${event.type}`,
                  payload: summarizeClientEvent(event),
                });
              }
              update(
                (prev) => {
                  const next: Partial<typeof snapshot> = {
                    status: statusFromEvent(event, prev.status),
                  };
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
                      const m = new Map(prev.toolTimings);
                      const existing = m.get(id);
                      if (event.type === EventType.STEP_STARTED) {
                        m.set(id, {
                          startedAt: ts ?? Date.now(),
                          finishedAt: existing?.finishedAt,
                        });
                      } else {
                        if (existing) {
                          m.set(id, {
                            startedAt: existing.startedAt,
                            finishedAt: ts ?? Date.now(),
                          });
                        } else {
                          m.set(id, {
                            startedAt: ts ?? Date.now(),
                            finishedAt: ts ?? Date.now(),
                          });
                        }
                      }
                      next.toolTimings = m;
                    }
                    if (
                      event.type === EventType.STEP_FINISHED &&
                      raw?.toolCallId &&
                      raw.isError === true
                    ) {
                      const errs = new Map(prev.toolErrors);
                      errs.set(raw.toolCallId, true);
                      next.toolErrors = errs;
                    }
                  }
                  return next;
                },
                { defer: true },
              );
            },
            onRunFinishedEvent: () => {
              pendingOptimisticIdRef.current = null;
              shouldReconnectRef.current = false;
              update(() => ({ isRunning: false, status: { kind: "idle" } }));
            },
            onRunFinalized: () => {
              update(() => ({ messages: [...currentAgent.messages] }));
            },
            onRunFailed: ({ error: err }) => {
              pendingOptimisticIdRef.current = null;
              if (isAbortError(err)) {
                // Deliberate local cut — keep the running state intact for
                // the reconnect on visibility:visible.
                writeClientTrace({
                  runId: currentTraceRunId ?? sessionId,
                  sessionId,
                  eventName: "client.run_failed.abort_ignored",
                  payload: { message: err.message },
                });
                return;
              }
              writeClientTrace({
                runId: currentTraceRunId ?? sessionId,
                sessionId,
                eventName: "client.run_failed",
                level: "error",
                payload: { message: err.message },
              });
              update(() => ({
                isRunning: false,
                status: { kind: "idle" },
                error: err.message,
                messages: [...currentAgent.messages],
              }));
            },
            onMessagesChanged: () => {
              update(() => ({ messages: [...currentAgent.messages] }), {
                defer: true,
              });
            },
            onMessagesSnapshotEvent: ({ event }) => {
              writeClientTrace({
                runId: currentTraceRunId ?? sessionId,
                sessionId,
                eventName: "client.messages_snapshot_applied",
                payload: { messageCount: event.messages.length },
              });
              const pendingOptimisticId = pendingOptimisticIdRef.current;
              pendingOptimisticIdRef.current = null;
              const lastMessage = event.messages[event.messages.length - 1];
              const boundMessageId =
                pendingOptimisticId &&
                lastMessage?.role === "user" &&
                lastMessage.id &&
                lastMessage.id !== pendingOptimisticId
                  ? lastMessage.id
                  : null;
              const survivingIds = new Set(event.messages.map((m) => m.id));
              update((prev) => {
                let renderKeyByMessageId = prev.renderKeyByMessageId;
                if (boundMessageId && pendingOptimisticId) {
                  const next = new Map(prev.renderKeyByMessageId);
                  next.set(boundMessageId, pendingOptimisticId);
                  renderKeyByMessageId = next;
                }
                return {
                  messages: event.messages,
                  renderKeyByMessageId,
                  turnFiles: pruneTurnFilesMap(prev.turnFiles, survivingIds),
                  error: null,
                };
              });
            },
          });
        }
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0 && subscription) {
            subscription.unsubscribe();
            subscription = null;
            cancelScheduledEmit();
          }
        };
      },
      getSnapshot() {
        return snapshot;
      },
      getServerSnapshot() {
        return serverSnapshot;
      },
      update,
    };
  }, [sessionId]);

  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );

  useEffect(() => {
    let cancelled = false;
    let retriedAfterCursorReset = false;
    let connecting = false;
    // Marks the in-flight connect() call as interrupted before detachActiveRun()
    // or abortRun(), because detachActiveRun() completes the RxJS stream without
    // throwing AbortError.
    let activeConnectInterrupted: (() => void) | null = null;

    const connect = async (cursor: SessionCursor, attempt = 0) => {
      if (cancelled || connecting) return;
      connecting = true;
      let interrupted = false;
      const markInterrupted = () => {
        interrupted = true;
      };
      activeConnectInterrupted = markInterrupted;
      let reloadAfterCursorReset = false;
      const runId = crypto.randomUUID();
      writeClientTrace({
        runId,
        sessionId,
        eventName: "client.connect.start",
        payload: { project, cursor, attempt },
      });
      try {
        await agent.connectAgent({
          runId,
          context: [
            { description: "project", value: project },
            { description: "sessionId", value: sessionId },
            ...(parentSessionId
              ? [{ description: "parentSessionId", value: parentSessionId }]
              : []),
          ],
          forwardedProps: { afterSeq: cursor.seq, epoch: cursor.epoch },
        });
        if (cancelled || interrupted) {
          writeClientTrace({
            runId,
            sessionId,
            eventName: "client.connect.aborted",
            payload: {
              attempt,
              reason: cancelled ? "unmounted" : "interrupted",
            },
          });
        } else {
          writeClientTrace({ runId, sessionId, eventName: "client.connect.complete" });
        }
      } catch (err) {
        if (cancelled) return;
        if (isCursorResetError(err) && !retriedAfterCursorReset) {
          retriedAfterCursorReset = true;
          reloadAfterCursorReset = true;
        } else if (isAbortError(err)) {
          // Deliberate cut (e.g. tab hidden). Swallow silently.
          writeClientTrace({
            runId,
            sessionId,
            eventName: "client.connect.aborted",
            payload: { attempt },
          });
        } else if (attempt + 1 < MAX_CONNECT_ATTEMPTS) {
          const delay = CONNECT_BACKOFF_MS[attempt];
          writeClientTrace({
            runId,
            sessionId,
            eventName: "client.connect.retry",
            payload: { attempt, delayMs: delay, next: attempt + 1 },
          });
          cancelPendingRetry();
          pendingRetryTimer = setTimeout(() => {
            pendingRetryTimer = null;
            void connect(cursor, attempt + 1);
          }, delay);
        } else {
          writeClientTrace({
            runId,
            sessionId,
            eventName: "client.connect.failed",
            level: "error",
            payload: {
              message: err instanceof Error ? err.message : String(err),
              attempts: MAX_CONNECT_ATTEMPTS,
            },
          });
          if (!cancelled) {
            store.update(() => ({
              isRunning: false,
              status: { kind: "idle" },
              error: err instanceof Error ? err.message : String(err),
            }));
          }
        }
      } finally {
        if (activeConnectInterrupted === markInterrupted) {
          activeConnectInterrupted = null;
        }
        connecting = false;
      }
      if (reloadAfterCursorReset && !cancelled) {
        await loadSnapshot();
      }
    };

    const loadSnapshot = async () => {
      pendingOptimisticIdRef.current = null;
      try {
        const query = new URLSearchParams();
        if (parentSessionId) query.set("parentSessionId", parentSessionId);
        if (parentSessionId) query.set("project", project);
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        const response = await fetch(
          `/api/agent/code/sessions/${encodeURIComponent(sessionId)}/snapshot${suffix}`,
        );
        if (!response.ok) {
          throw new Error(`Failed to load coding-agent session: ${response.status}`);
        }
        const snapshot = await response.json() as SessionSnapshot;
        if (cancelled) return;

        pendingOptimisticIdRef.current = null;
        agent.setMessages(snapshot.messages);
        cursorRef.current = snapshot.cursor;
        pendingTerminalCursorRef.current = null;
        shouldReconnectRef.current = snapshot.running;
        store.update(() => ({
          messages: [...agent.messages],
          isLoading: false,
          isRunning: snapshot.running,
          status: snapshot.running ? { kind: "thinking" } : { kind: "idle" },
          error: null,
          toolErrors: new Map(),
          toolTimings: new Map(),
          turnFiles: turnFilesMapFromRecord(snapshot.turnFiles),
          // Rehydration (ticket 04): seed the queues from the worker's
          // surviving queues (follow-up or promoted steering); the connect
          // stream's queue-updates sync them from here on.
          pendingQueues: pendingQueuesOf(snapshot.pending),
        }));
        if (snapshot.running && snapshot.cursor) {
          // Do not await the full SSE stream here: callers (including the
          // null-cursor branch of ensureConnected) need loadSnapshot() to
          // settle once state is hydrated so `recovering` is released.
          void connect(snapshot.cursor);
        }
      } catch (err) {
        if (cancelled) return;
        store.update(() => ({
          isLoading: false,
          isRunning: false,
          status: { kind: "idle" },
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    };

    // Guards re-entrancy into ensureConnected specifically. Deliberately
    // separate from `connecting` (which connect() owns): a zombie stream
    // (page frozen mid-request) leaves `connecting` stuck at true forever,
    // since connect()'s awaited call never settles on its own — exactly the
    // case ensureConnected exists to break out of via detachActiveRun().
    let recovering = false;

    let pendingRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelPendingRetry = () => {
      if (pendingRetryTimer) {
        clearTimeout(pendingRetryTimer);
        pendingRetryTimer = null;
      }
    };

    // Kills any zombie stream (e.g. a page frozen mid-request by the mobile OS)
    // before resuming, then resumes from the last acknowledged cursor.
    const ensureConnected = async (reason: string) => {
      if (cancelled || recovering) return;
      if (!shouldReconnectRef.current) return;
      cancelPendingRetry();
      const cursor = cursorRef.current;
      if (!cursor) {
        // Run started but no cursor event has arrived yet (e.g. tab was
        // hidden before RUN_STARTED). Fall back to snapshot, which fetches
        // a fresh cursor and will reconnect itself if still running.
        writeClientTrace({
          runId: crypto.randomUUID(),
          sessionId,
          eventName: "client.reconnect.trigger",
          payload: { reason, fallback: "loadSnapshot", reason_detail: "null_cursor" },
        });
        recovering = true;
        try {
          await loadSnapshot();
        } finally {
          recovering = false;
        }
        return;
      }
      let shouldConnect = false;
      recovering = true;
      try {
        writeClientTrace({
          runId: crypto.randomUUID(),
          sessionId,
          eventName: "client.reconnect.trigger",
          payload: { reason },
        });
        activeConnectInterrupted?.();
        await agent.detachActiveRun();
        if (cancelled) return;
        pendingOptimisticIdRef.current = null;
        shouldConnect = true;
      } finally {
        // Release `recovering` before starting the new stream so a later
        // pageshow/online/focus can still break out if this reconnect hangs.
        recovering = false;
      }
      if (shouldConnect && !cancelled) {
        void connect(cursor);
      }
    };

    const cutStream = (reason: string) => {
      if (!shouldReconnectRef.current) return;
      cancelPendingRetry();
      pendingOptimisticIdRef.current = null;
      writeClientTrace({
        runId: crypto.randomUUID(),
        sessionId,
        eventName: "client.stream.cut",
        payload: { reason },
      });
      activeConnectInterrupted?.();
      agent.abortRun();
    };

    const reconnectNow = (reason: string) => {
      if (cancelled || recovering) return;
      if (!shouldReconnectRef.current) return;
      void ensureConnected(reason);
    };

    const seed = agentRef.current?.seed ?? null;
    if (seed) {
      // The server render already delivered the messages and the cursor they
      // correspond to. Resume from that cursor directly; the worker replays
      // everything after it, including whatever it emitted while the HTML was
      // in flight. loadSnapshot stays reachable as the recovery path (409
      // cursor reset from a worker restart, or a run with no cursor yet).
      if (seed.running && seed.cursor) {
        void connect(seed.cursor);
      }
    } else {
      void loadSnapshot();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        cutStream("visibility:hidden");
        return;
      }
      reconnectNow("visibility:visible");
    };
    // Page Lifecycle API (Chrome/Edge Mobile/Desktop): fired before the OS
    // freezes the page execution context mid-request.
    const handleFreeze = () => {
      cutStream("freeze");
    };
    // Fired when the page is un-frozen (resumed) by the OS.
    const handleResume = () => {
      reconnectNow("resume");
    };
    // Standard bfcache entry event (and page dismissal).
    const handlePageHide = () => {
      cutStream("pagehide");
    };
    // iOS Safari can restore a frozen page from bfcache without re-running
    // effects or firing visibilitychange — pageshow is the reliable signal.
    const handlePageShow = () => {
      reconnectNow("pageshow");
    };
    const handleOnline = () => {
      if (document.visibilityState !== "visible") return;
      reconnectNow("online");
    };
    const handleFocus = () => {
      if (document.visibilityState !== "visible") return;
      reconnectNow("focus");
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.addEventListener("freeze", handleFreeze);
    document.addEventListener("resume", handleResume);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", handleFocus);
    return () => {
      cancelled = true;
      cancelPendingRetry();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.removeEventListener("freeze", handleFreeze);
      document.removeEventListener("resume", handleResume);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", handleFocus);
      void agent.abortRun();
    };
  }, [agent, project, sessionId, parentSessionId, store]);

  const items = useMemo(
    () => groupItems(state.messages, state.toolErrors, state.toolTimings, { project }),
    [state.messages, state.toolErrors, state.toolTimings, project],
  );

  const enqueueFollowUp = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      // The composer keeps its draft until this resolves: on failure the
      // text stays in the textarea and the error surfaces in the banner.
      await postQueue(store, "/api/agent/code/follow-up", {
        sessionId,
        text: trimmed,
      }, "Failed to queue follow-up");
    },
    [sessionId, store],
  );

  const sendMessage = useCallback(
    async (
      content: string | InputContent[],
      options?: SendMessageOptions,
    ): Promise<boolean> => {
      if (state.isRunning) {
        // Message Edit is a rewind of a finished history: it cannot run
        // against a live turn (the worker refuses, `navigateTree` throws).
        if (options?.branchFromMessageId) {
          store.update(() => ({
            error: "A message cannot be edited while a turn is running",
          }));
          return false;
        }
        // Submit duality (ticket 03): with an active turn there is no new
        // turn to open — a second concurrent prompt would only earn the
        // worker's "Session is already running". Plain text goes through
        // the ticket-01 followUp path instead; anything else is a visible
        // error, never a silent enqueue of something the queue rejects.
        // False keeps the caller's draft (ticket 04): the composer only
        // clears after the worker accepted the text.
        const text = queueablePlainText(content);
        if (text === null) {
          store.update(() => ({
            error:
              "Attachments cannot be queued while a turn is running (plain text only)",
          }));
          return false;
        }
        try {
          await enqueueFollowUp(text);
          return true;
        } catch {
          // Error already in the banner; the caller keeps its draft.
          return false;
        }
      }
      if (state.isLoading) {
        store.update(() => ({ error: "Coding agent session is still loading" }));
        return false;
      }
      if (!modelId) {
        store.update(() => ({ error: "No model selected" }));
        return false;
      }
      const runId = crypto.randomUUID();
      writeClientTrace({
        runId,
        sessionId,
        eventName: "client.run.start",
        payload: {
          project,
          modelId,
          promptLength: contentTextLength(content),
          ...contentAttachmentCounts(content),
        },
      });
      store.update(() => ({
        error: null,
        isRunning: true,
        status: { kind: "thinking" } as AgentStatus,
      }));
      shouldReconnectRef.current = true;
      const branchFromMessageId = options?.branchFromMessageId;
      // Held only for a Message Edit, to put the transcript back if the run
      // never reaches the worker (see the catch below).
      const displacedMessages = branchFromMessageId
        ? [...agent.messages]
        : null;
      // A run the worker refuses before the stream exists (a busy Message Edit,
      // a missing session, a blocked model) opens no Turn: the caller learns it
      // from the return value and keeps its draft, exactly as with the queue
      // operations. The reason is already in the banner (`onRunFailed`).
      let accepted = true;
      let runStarted = false;
      if (branchFromMessageId) {
        // Message Edit (ADR 0015): the abandoned branch disappears in the same
        // frame as the submit. The run's MESSAGES_SNAPSHOT is the authority on
        // what actually survives (and prunes `turnFiles` in memory); this is
        // only what the user sees until then.
        const editedIndex = agent.messages.findIndex(
          (message) => message.id === branchFromMessageId,
        );
        if (editedIndex >= 0) {
          agent.setMessages(agent.messages.slice(0, editedIndex));
        }
      }
      // Both normal sends and Message Edits render optimistically under an
      // ephemeral client id until the worker's MESSAGES_SNAPSHOT delivers the
      // persisted UUID (never reusing branchFromMessageId).
      const optimisticId = `optimistic-${crypto.randomUUID()}`;
      pendingOptimisticIdRef.current = optimisticId;
      agent.addMessage({ id: optimisticId, role: "user", content });
      try {
        await agent.runAgent(
          {
            runId,
            context: [
              { description: "project", value: project },
              { description: "sessionId", value: sessionId },
              { description: "modelId", value: modelId },
              ...(thinkingLevel
                ? [{ description: "thinkingLevel", value: thinkingLevel }]
                : []),
            ],
            forwardedProps: branchFromMessageId ? { branchFromMessageId } : {},
          },
          {
            onRunStartedEvent: () => {
              runStarted = true;
            },
            onRunFailed: ({ error: err }) => {
              if (!runStarted && !isAbortError(err)) {
                shouldReconnectRef.current = false;
              }
              writeClientTrace({
                runId,
                sessionId,
                eventName: "client.run.failed_callback",
                level: "error",
                payload: { message: err.message },
              });
            },
            onRunFinalized: () => {
              writeClientTrace({
                runId,
                sessionId,
                eventName: "client.run.finalized",
                payload: { messageCount: agent.messages.length },
              });
            },
          },
        );
        writeClientTrace({
          runId,
          sessionId,
          eventName: "client.run.complete",
        });
      } catch (err) {
        pendingOptimisticIdRef.current = null;
        if (!runStarted && !isAbortError(err)) {
          shouldReconnectRef.current = false;
        }
        writeClientTrace({
          runId,
          sessionId,
          eventName: "client.run.threw",
          level: "error",
          payload: { message: err instanceof Error ? err.message : String(err) },
        });
        // A Message Edit is the only run whose optimistic client state diverges
        // from the worker when the request never lands: the transcript was
        // already truncated locally. Put it back as it was — the worker's own
        // history is the next snapshot's business.
        if (displacedMessages) {
          agent.setMessages(displacedMessages);
        }
        accepted = false;
      }
      return accepted;
    },
    [agent, project, sessionId, modelId, thinkingLevel, state.isLoading, state.isRunning, enqueueFollowUp, store],
  );

  const cancel = useCallback(async (): Promise<string | null> => {
    const runId = crypto.randomUUID();
    writeClientTrace({
      runId,
      sessionId,
      eventName: "client.cancel.request",
    });
    let cleared: PendingQueues;
    try {
      const response = await fetch("/api/agent/code/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      if (!response.ok) {
        throw new Error(`Failed to cancel turn: ${response.status}`);
      }
      const result = (await response.json()) as {
        cancelled?: unknown;
        cleared?: { steering?: unknown; followUp?: unknown };
      };
      cleared = pendingQueuesOf(result.cleared);
    } catch (err) {
      store.update(() => ({
        error: err instanceof Error ? err.message : "Failed to cancel turn",
      }));
      return null;
    }
    // The abort closed the run stream, so a queue-update for the drain may
    // never arrive: drop the queues optimistically. The drained text returns
    // to the caller as an editable draft — never auto-reenqueued, never
    // executed. Same derivation as the chip, so abort and rehydration agree.
    store.update(() => ({ pendingQueues: emptyPendingQueues() }));
    return pendingChipText(cleared);
  }, [sessionId, store]);

  const clearQueue = useCallback(async () => {
    // Edit/delete share this: the textarea draft is owned by the caller
    // (edit restores the pending text, delete drops it), so the hook only
    // surfaces the error in the banner and rejects.
    await postQueue(store, "/api/agent/code/clear-queue", { sessionId }, "Failed to clear queued message");
  }, [sessionId, store]);

  const promoteToSteering = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      await postQueue(store, "/api/agent/code/steer", {
        sessionId,
        text: trimmed,
      }, "Failed to promote to steering");
    },
    [sessionId, store],
  );

  return {
    messages: state.messages,
    items,
    renderKeyByMessageId: state.renderKeyByMessageId,
    toolErrors: state.toolErrors,
    turnFiles: state.turnFiles,
    isRunning: state.isRunning,
    isLoading: state.isLoading,
    sendMessage,
    pendingQueues: state.pendingQueues,
    enqueueFollowUp,
    clearQueue,
    promoteToSteering,
    status: state.status,
    error: state.error,
    cancel,
  };
}
