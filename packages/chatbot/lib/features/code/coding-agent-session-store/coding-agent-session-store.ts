import {
  EventType,
  type BaseEvent,
  type InputContent,
  type Message,
} from "@ag-ui/client";
import type { OutgoingComment } from "coding-agent/protocol";
import { ConnectableHttpAgent } from "../connectable-http-agent";
import { writeClientTrace } from "../client-trace";
import { contentAttachmentCounts, contentTextLength } from "../attachments";
import {
  emptyPendingQueues,
  pendingChipText,
  pendingQueuesOf,
} from "../pending-queues";
import { turnFilesMapFromRecord } from "../turn-files";
import {
  deriveCommentTurnUserMessageIdByThreadId,
  reduceAgentEvent,
  toolErrorsFromMessages,
} from "./agent-event-reducer";
import {
  createSessionLifecycle,
  isAbortError,
} from "./session-lifecycle";
import type {
  CodingAgentSessionStore,
  CodingAgentSessionStoreArgs,
  CodingAgentSessionStoreDeps,
  CodingAgentTransport,
  ControlState,
  FrameScheduler,
  PageDocumentTarget,
  PageWindowTarget,
  PublicSnapshot,
  SendMessageOptions,
  SendMessageResult,
  TurnConfig,
} from "./types";

export type {
  AgentStatus,
  CodingAgentSessionStore,
  CodingAgentSessionStoreArgs,
  CodingAgentSessionStoreDeps,
  CodingAgentTransport,
  ControlState,
  FrameScheduler,
  InteractiveCodingAgentSessionStoreArgs,
  PageDocumentTarget,
  PageWindowTarget,
  PublicSnapshot,
  ReadonlyCodingAgentSessionStoreArgs,
  SendMessageOptions,
  SendMessageResult,
  ToolTiming,
  TurnConfig,
} from "./types";
export type { CodingAgentTransportFactory } from "./types";
export type {
  AgentEventReduceResult,
  AgentEventReducer,
  CursorEvent,
} from "./agent-event-reducer";

function getEventRunId(event: BaseEvent): string | undefined {
  return (event as { runId?: string }).runId;
}

function summarizeClientEvent(event: BaseEvent): Record<string, unknown> {
  switch (event.type) {
    case EventType.MESSAGES_SNAPSHOT:
      return {
        type: event.type,
        messageCount:
          ((event as { messages?: Message[] }).messages ?? []).length,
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

function resolveFetch(deps: CodingAgentSessionStoreDeps): typeof fetch {
  return (
    deps.fetch ??
    ((input, init) => globalThis.fetch(input, init))
  );
}

function resolveDocument(
  deps: CodingAgentSessionStoreDeps,
): PageDocumentTarget | null {
  if (deps.document !== undefined) return deps.document;
  return typeof document !== "undefined"
    ? (document as unknown as PageDocumentTarget)
    : null;
}

function resolveWindow(
  deps: CodingAgentSessionStoreDeps,
): PageWindowTarget | null {
  if (deps.window !== undefined) return deps.window;
  return typeof window !== "undefined"
    ? (window as unknown as PageWindowTarget)
    : null;
}

function resolveScheduler(
  deps: CodingAgentSessionStoreDeps,
): FrameScheduler | null {
  if (deps.scheduler !== undefined) return deps.scheduler;
  if (
    typeof requestAnimationFrame !== "function" ||
    typeof cancelAnimationFrame !== "function"
  ) {
    return null;
  }
  return {
    requestAnimationFrame: (callback) => requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => cancelAnimationFrame(handle),
  };
}

export function createCodingAgentSessionStore(
  args: CodingAgentSessionStoreArgs,
  deps: CodingAgentSessionStoreDeps = {},
): CodingAgentSessionStore {
  const isReadonly = args.mode === "readonly";
  const seed = args.initialSnapshot ?? null;
  const fetchImpl = resolveFetch(deps);
  const documentTarget = resolveDocument(deps);
  const windowTarget = resolveWindow(deps);
  const scheduler = resolveScheduler(deps);

  const transportSource = deps.transport;
  const transportConfig = {
    runUrl: "/api/agent/code",
    connectUrl: "/api/agent/code/connect",
    threadId: args.sessionId,
    initialMessages: seed?.messages ?? [],
    fetch: fetchImpl,
  };
  const agent: CodingAgentTransport =
    typeof transportSource === "function"
      ? transportSource(transportConfig)
      : (transportSource ?? new ConnectableHttpAgent(transportConfig));

  // The server render and the first client render must agree, so both start
  // from this one object — including `turnFiles`, which is persisted in the
  // Pi session and delivered inside `SessionSnapshot`.
  const seeded: PublicSnapshot = {
    // Copied, not aliased: React may hold this object as the server snapshot
    // across renders, and the agent mutates its own array as messages arrive.
    messages: seed ? [...seed.messages] : [...agent.messages],
    isRunning: seed?.running ?? agent.isRunning ?? false,
    isLoading: seed === null,
    status: seed?.running
      ? { kind: "thinking" }
      : { kind: "idle" },
    error: null,
    renderKeyByMessageId: new Map<string, string>(),
    toolErrors: toolErrorsFromMessages(seed?.messages ?? []),
    toolTimings: new Map(),
    turnFiles: turnFilesMapFromRecord(seed?.turnFiles),
    // Rehydration (ticket 04): a reload with an armed message restores the
    // chip straight from the snapshot — no queue-update needed first.
    // Queue-update events keep it in sync from here on.
    pendingQueues: pendingQueuesOf(seed?.pending),
    commentThreads: seed?.commentThreads ? [...seed.commentThreads] : [],
    activeTurnThreadIds: seed?.activeTurnThreadIds
      ? [...seed.activeTurnThreadIds]
      : [],
    commentTurnUserMessageIdByThreadId:
      deriveCommentTurnUserMessageIdByThreadId(seed?.commentThreads ?? []),
  };

  let snapshot: PublicSnapshot = seeded;

  // `snapshot` is replaced rather than mutated, so keeping the initial object
  // here keeps getServerSnapshot stable for React while the live snapshot
  // moves on.
  const serverSnapshot = seeded;

  let control: ControlState = {
    cursor: seed?.cursor ?? null,
    pendingTerminalCursor: null,
    shouldReconnect: seed?.running ?? false,
    pendingOptimisticId: null,
  };

  let turnConfig: TurnConfig = {
    modelId: isReadonly ? "" : args.modelId,
    thinkingLevel: isReadonly ? null : (args.thinkingLevel ?? null),
  };

  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());

  // During reasoning bursts the worker streams ~100 chunks/s, and every one of
  // them lands here. Notifying React per chunk re-runs projectTranscript over the
  // whole history and re-renders the conversation, so the cost grows with the
  // session. Coalesce notifications into one per frame instead. The snapshot
  // itself is always updated synchronously, so getSnapshot never lags behind
  // the stream and useSyncExternalStore cannot tear.
  let scheduledEmit: number | null = null;

  const cancelScheduledEmit = () => {
    if (scheduledEmit === null) return;
    scheduler?.cancelAnimationFrame?.(scheduledEmit);
    scheduledEmit = null;
  };

  const scheduleEmit = () => {
    if (scheduledEmit !== null) return;
    if (!scheduler) {
      emit();
      return;
    }
    scheduledEmit = scheduler.requestAnimationFrame(() => {
      scheduledEmit = null;
      emit();
    });
  };

  const applySnapshotPatch = (
    patch: Partial<PublicSnapshot>,
    options?: { defer?: boolean },
  ) => {
    const safePatch = patch.messages
      ? { ...patch, messages: [...patch.messages] }
      : patch;
    snapshot = { ...snapshot, ...safePatch };
    // `defer` is opt-in: only the high-frequency streaming paths use it, so
    // lifecycle transitions (run start/finish/error, snapshots) still notify
    // synchronously and settle the UI immediately.
    if (options?.defer) {
      scheduleEmit();
      return;
    }
    cancelScheduledEmit();
    emit();
  };

  const applyControlPatch = (patch: Partial<ControlState>) => {
    control = { ...control, ...patch };
  };

  const setTurnConfig = (config: Partial<TurnConfig>) => {
    if (isReadonly) return;
    const next: TurnConfig = { ...turnConfig };
    if ("modelId" in config && typeof config.modelId === "string") {
      next.modelId = config.modelId;
    }
    if ("thinkingLevel" in config) {
      next.thinkingLevel = config.thinkingLevel ?? null;
    }
    turnConfig = next;
  };

  const trace = (input: Parameters<typeof writeClientTrace>[0]) =>
    writeClientTrace(input, fetchImpl);

  let agentSubscription: { unsubscribe: () => void } | null = null;
  let currentTraceRunId: string | null = null;
  let lastProcessedEvent: BaseEvent | null = null;
  let transportSeeded = false;

  const processAgentEvent = (event: BaseEvent) => {
    if (isLocalAbortRunError(event)) {
      // Not a real terminal event: the run is still active on the worker.
      // Leave cursor/reconnect/status untouched so the next visibility:visible
      // can resume it, but clear any pending optimistic id so a later snapshot
      // cannot cross-bind.
      applyControlPatch({ pendingOptimisticId: null });
      trace({
        runId: getEventRunId(event) ?? currentTraceRunId ?? args.sessionId,
        sessionId: args.sessionId,
        eventName: "client.run_error.abort_ignored",
        payload: {
          message: (event as { message?: string }).message,
        },
      });
      return;
    }

    const result = reduceAgentEvent(event, snapshot, control);
    if (result.controlPatch) applyControlPatch(result.controlPatch);

    const eventRunId = getEventRunId(event);
    if (eventRunId) currentTraceRunId = eventRunId;
    if (shouldTraceClientEvent(event)) {
      trace({
        runId: eventRunId ?? currentTraceRunId ?? args.sessionId,
        sessionId: args.sessionId,
        eventName: `client.event.${event.type}`,
        payload: summarizeClientEvent(event),
      });
    }
    if (event.type === EventType.MESSAGES_SNAPSHOT) {
      trace({
        runId: currentTraceRunId ?? args.sessionId,
        sessionId: args.sessionId,
        eventName: "client.messages_snapshot_applied",
        payload: {
          messageCount:
            ((event as { messages?: Message[] }).messages ?? []).length,
        },
      });
    }
    if (result.snapshotPatch) {
      // Notify React only when the reducer produced a public patch; a
      // control-only event (cursor) updates state silently with 0 renders.
      applySnapshotPatch(result.snapshotPatch, { defer: result.defer });
    }
  };

  const processAgentEventOnce = (event: BaseEvent) => {
    if (lastProcessedEvent === event) return;
    lastProcessedEvent = event;
    processAgentEvent(event);
  };

  const subscribeToAgent = (): (() => void) => {
    if (agentSubscription) {
      const existing = agentSubscription;
      return () => {
        if (agentSubscription === existing) agentSubscription = null;
        existing.unsubscribe();
      };
    }
    const subscription = agent.subscribe({
      onToolCallStartEvent: ({ event, messages }) => {
        if (isDuplicateToolCallStart(messages, event)) {
          return { stopPropagation: true };
        }
        return undefined;
      },
      onEvent: ({ event }) => {
        lastProcessedEvent = event;
        processAgentEvent(event);
      },
      // @ag-ui calls `onEvent` first and then the type-specific callback with
      // the same event object; the shared guard keeps the latter from
      // processing an event twice.
      onRunStartedEvent: ({ event }) => processAgentEventOnce(event),
      onRunFinishedEvent: ({ event }) => processAgentEventOnce(event),
      onRunErrorEvent: ({ event }) => processAgentEventOnce(event),
      onMessagesSnapshotEvent: ({ event }) => processAgentEventOnce(event),
      onRunFinalized: () => {
        applySnapshotPatch({ messages: [...agent.messages] });
      },
      onRunFailed: ({ error: err }) => {
        applyControlPatch({ pendingOptimisticId: null });
        if (isAbortError(err)) {
          // Deliberate local cut — keep the running state intact for the
          // reconnect on visibility:visible.
          trace({
            runId: currentTraceRunId ?? args.sessionId,
            sessionId: args.sessionId,
            eventName: "client.run_failed.abort_ignored",
            payload: { message: err.message },
          });
          return;
        }
        trace({
          runId: currentTraceRunId ?? args.sessionId,
          sessionId: args.sessionId,
          eventName: "client.run_failed",
          level: "error",
          payload: { message: err.message },
        });
        applySnapshotPatch({
          isRunning: false,
          status: { kind: "idle" },
          error: err.message,
          messages: [...agent.messages],
          activeTurnThreadIds: [],
        });
      },
      onMessagesChanged: () => {
        applySnapshotPatch({ messages: [...agent.messages] }, { defer: true });
      },
    });
    agentSubscription = subscription;
    return () => {
      if (agentSubscription === subscription) agentSubscription = null;
      subscription.unsubscribe();
    };
  };

  const lifecycle = createSessionLifecycle({
    agent,
    project: args.project,
    sessionId: args.sessionId,
    parentSessionId: args.parentSessionId,
    initialSnapshot: seed,
    fetch: fetchImpl,
    documentTarget,
    windowTarget,
    getControl: () => control,
    updateControl: applyControlPatch,
    applySnapshotPatch,
    subscribeAgent: subscribeToAgent,
  });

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
  const postQueue = async (
    path: string,
    body: unknown,
    action: string,
  ): Promise<void> => {
    applySnapshotPatch({ error: null });
    let response: Response;
    try {
      response = await fetchImpl(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? `${action}: worker unreachable (${err.message})`
          : `${action}: worker unreachable`;
      applySnapshotPatch({ error: message });
      throw err instanceof Error ? err : new Error(message);
    }
    if (!response.ok) {
      const detail = await response
        .text()
        .then((text) => text.trim(), () => "");
      const message = detail || `${action}: ${response.status}`;
      applySnapshotPatch({ error: message });
      throw new Error(message);
    }
  };

  const enqueueFollowUp = async (text: string): Promise<void> => {
    if (isReadonly) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    // The composer keeps its draft until this resolves: on failure the
    // text stays in the textarea and the error surfaces in the banner.
    await postQueue(
      "/api/agent/code/follow-up",
      {
        sessionId: args.sessionId,
        text: trimmed,
      },
      "Failed to queue follow-up",
    );
  };

  const sendMessage = async (
    content: string | InputContent[],
    options?: SendMessageOptions,
  ): Promise<SendMessageResult> => {
    if (isReadonly) return { accepted: false };
    const current = snapshot;
    if (current.isRunning) {
      // Message Edit is a rewind of a finished history: it cannot run
      // against a live turn (the worker refuses, `navigateTree` throws).
      if (options?.branchFromMessageId) {
        applySnapshotPatch({
          error: "A message cannot be edited while a turn is running",
        });
        return { accepted: false, rejectedBeforeStart: true };
      }
      // Submit duality (ticket 03): with an active turn there is no new
      // turn to open — a second concurrent prompt would only earn the
      // worker's "Session is already running". Plain text goes through
      // the ticket-01 followUp path instead; anything else is a visible
      // error, never a silent enqueue of something the queue rejects.
      // Plain text only mid-turn: structured comments are never queued.
      const text = queueablePlainText(content);
      if (text === null) {
        applySnapshotPatch({
          error:
            "Attachments cannot be queued while a turn is running (plain text only)",
        });
        return { accepted: false, rejectedBeforeStart: true };
      }
      try {
        await enqueueFollowUp(text);
        return { accepted: true };
      } catch {
        // Error already in the banner; the caller keeps its draft.
        return { accepted: false, rejectedBeforeStart: true };
      }
    }
    if (current.isLoading) {
      applySnapshotPatch({ error: "Coding agent session is still loading" });
      return { accepted: false, rejectedBeforeStart: true };
    }
    const modelId = turnConfig.modelId;
    if (!modelId) {
      applySnapshotPatch({ error: "No model selected" });
      return { accepted: false, rejectedBeforeStart: true };
    }
    const runId = crypto.randomUUID();
    trace({
      runId,
      sessionId: args.sessionId,
      eventName: "client.run.start",
      payload: {
        project: args.project,
        modelId,
        promptLength: contentTextLength(content),
        ...contentAttachmentCounts(content),
      },
    });
    applySnapshotPatch({
      error: null,
      isRunning: true,
      status: { kind: "thinking" },
    });
    applyControlPatch({ shouldReconnect: true });
    const branchFromMessageId = options?.branchFromMessageId;
    const comments: OutgoingComment[] | undefined = options?.comments;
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
    let rejectedBeforeStart = false;
    let runStarted = false;
    let runErrored = false;
    let runErroredBeforeStart = false;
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
    applyControlPatch({ pendingOptimisticId: optimisticId });
    agent.addMessage({ id: optimisticId, role: "user", content });
    // Mirror the optimistic message into the public snapshot immediately so
    // the UI does not depend on the transport notifying onMessagesChanged
    // synchronously.
    applySnapshotPatch({ messages: [...agent.messages] });

    // A rejection before RUN_STARTED means the worker never accepted the
    // Turn: drop the optimistic message (or restore the Message Edit
    // transcript) and tell the caller to re-merge rejected comments.
    const rollbackBeforeStart = () => {
      applyControlPatch({ pendingOptimisticId: null });
      if (displacedMessages) {
        agent.setMessages(displacedMessages);
      } else {
        agent.setMessages(
          agent.messages.filter((message) => message.id !== optimisticId),
        );
      }
      applySnapshotPatch({
        messages: [...agent.messages],
        activeTurnThreadIds: [],
      });
    };

    try {
      const forwardedProps: Record<string, unknown> = {};
      if (branchFromMessageId) {
        forwardedProps.branchFromMessageId = branchFromMessageId;
      }
      if (comments && comments.length > 0) {
        forwardedProps.comments = comments;
      }
      await agent.runAgent(
        {
          runId,
          context: [
            { description: "project", value: args.project },
            { description: "sessionId", value: args.sessionId },
            { description: "modelId", value: modelId },
            ...(turnConfig.thinkingLevel
              ? [
                  {
                    description: "thinkingLevel",
                    value: turnConfig.thinkingLevel,
                  },
                ]
              : []),
          ],
          forwardedProps,
        },
        {
          onRunStartedEvent: () => {
            runStarted = true;
          },
          onRunErrorEvent: () => {
            runErrored = true;
            if (!runStarted) runErroredBeforeStart = true;
          },
          onRunFailed: ({ error: err }) => {
            if (!runStarted && !isAbortError(err)) {
              applyControlPatch({ shouldReconnect: false });
            }
            trace({
              runId,
              sessionId: args.sessionId,
              eventName: "client.run.failed_callback",
              level: "error",
              payload: { message: err.message },
            });
          },
          onRunFinalized: () => {
            trace({
              runId,
              sessionId: args.sessionId,
              eventName: "client.run.finalized",
              payload: { messageCount: agent.messages.length },
            });
          },
        },
      );
      trace({
        runId,
        sessionId: args.sessionId,
        eventName: "client.run.complete",
      });
      if (runErroredBeforeStart && !runStarted) {
        applyControlPatch({ shouldReconnect: false });
        rollbackBeforeStart();
        accepted = false;
        rejectedBeforeStart = true;
      } else if (runErrored) {
        // The stream failed after RUN_STARTED: the Worker already accepted the
        // prompt/comments, so the optimistic message stays and nothing is
        // restored to pending comments.
        accepted = false;
      }
    } catch (err) {
      applyControlPatch({ pendingOptimisticId: null });
      trace({
        runId,
        sessionId: args.sessionId,
        eventName: "client.run.threw",
        level: "error",
        payload: {
          message: err instanceof Error ? err.message : String(err),
        },
      });
      if (!runStarted) {
        if (!isAbortError(err)) {
          applyControlPatch({ shouldReconnect: false });
        }
        rollbackBeforeStart();
        rejectedBeforeStart = true;
      }
      accepted = false;
    }
    return rejectedBeforeStart
      ? { accepted, rejectedBeforeStart: true }
      : { accepted };
  };

  const setCommentThreadResolved = async (
    threadId: string,
    resolved: boolean,
  ): Promise<boolean> => {
    if (isReadonly) return false;
    let response: Response;
    try {
      response = await fetchImpl(
        `/api/agent/code/sessions/${encodeURIComponent(args.sessionId)}/comment-threads/${encodeURIComponent(threadId)}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved }),
        },
      );
    } catch {
      return false;
    }
    if (!response.ok) return false;
    const existing = snapshot.commentThreads;
    if (existing.some((thread) => thread.id === threadId)) {
      applySnapshotPatch({
        commentThreads: existing.map((thread) =>
          thread.id === threadId ? { ...thread, resolved } : thread,
        ),
      });
    }
    return true;
  };

  const clearQueue = async (): Promise<void> => {
    if (isReadonly) return;
    // Edit/delete share this: the textarea draft is owned by the caller
    // (edit restores the pending text, delete drops it), so the hook only
    // surfaces the error in the banner and rejects.
    await postQueue(
      "/api/agent/code/clear-queue",
      { sessionId: args.sessionId },
      "Failed to clear queued message",
    );
  };

  const promoteToSteering = async (text: string): Promise<void> => {
    if (isReadonly) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    await postQueue(
      "/api/agent/code/steer",
      {
        sessionId: args.sessionId,
        text: trimmed,
      },
      "Failed to promote to steering",
    );
  };

  const cancel = async (): Promise<string | null> => {
    if (isReadonly) return null;
    const runId = crypto.randomUUID();
    trace({
      runId,
      sessionId: args.sessionId,
      eventName: "client.cancel.request",
    });
    let cleared: ReturnType<typeof pendingQueuesOf>;
    try {
      const response = await fetchImpl("/api/agent/code/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: args.sessionId }),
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
      applySnapshotPatch({
        error: err instanceof Error ? err.message : "Failed to cancel turn",
      });
      return null;
    }
    // The abort closed the run stream, so a queue-update for the drain may
    // never arrive: drop the queues optimistically. The drained text returns
    // to the caller as an editable draft — never auto-reenqueued, never
    // executed. Same derivation as the chip, so abort and rehydration agree.
    applySnapshotPatch({ pendingQueues: emptyPendingQueues() });
    return pendingChipText(cleared);
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) cancelScheduledEmit();
      };
    },
    getSnapshot() {
      return snapshot;
    },
    getServerSnapshot() {
      return serverSnapshot;
    },
    start() {
      if (
        !transportSeeded &&
        seed &&
        seed.messages.length > 0 &&
        agent.messages.length === 0
      ) {
        transportSeeded = true;
        // Seed an injected transport from the SSR snapshot on the client, not
        // during server rendering (the production transport already receives
        // the same initialMessages in its constructor).
        agent.setMessages(seed.messages);
      }
      return lifecycle.start();
    },
    setTurnConfig,
    sendMessage,
    setCommentThreadResolved,
    enqueueFollowUp,
    clearQueue,
    promoteToSteering,
    cancel,
  };
}
