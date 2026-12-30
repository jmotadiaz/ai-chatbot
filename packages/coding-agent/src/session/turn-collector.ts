import { getTraceLogger, retainTraceSink } from "tracing";
import { PiToAguiTranslator } from "../agui/pi-to-agui-translator";
import {
  AguiEventType as EventType,
  CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT,
  FILES_CHANGED_EVENT,
  isSyncPoint,
  isTerminal,
  type AguiEvent,
} from "../agui/agui-event";
import {
  TURN_FILES_CUSTOM_TYPE,
  collectBranchMessageIds,
  extractUserMessageText,
  projectBranchTranscript,
  type TurnFilesCustomEntryData,
} from "../agui/branch-transcript-projector";
import { assistantIdFromReasoningId } from "../agui/message-ids";
import {
  getSessionMessageIdentity,
  readMessageId,
} from "./message-identity";
import {
  appendCommentBlocks,
  applyCommentInputs,
  commentInputsFromPlan,
  composeCommentBlock,
  type PlannedComment,
} from "./comment-threads";
import {
  clearActiveTurnComments,
  createActiveTurnComments,
  setActiveTurnComments,
} from "../extensions/comment-threads/index";
import { PromptAssembler, type PreparedPrompt } from "./prompt-assembler";
import type { CodingAgentEvent } from "../index";
import {
  type SessionEntry,
  appendAguiEvent,
  ensureEventLog,
  incrementCount,
  sessionCwd,
} from "./session-entry";
import {
  captureGitFileState,
  diffTurnFiles,
  type GitFileState,
  type TurnChangedFile,
} from "./turn-git-state";

/**
 * Whether a persisted Pi `assistant` message produces at least one visible
 * block in the UI (`buildConversationBlocks`): non-empty trimmed text,
 * non-empty trimmed thinking, or at least one tool call. Empty error/aborted
 * assistant messages return false so `turn_files` never anchors to an
 * invisible row.
 */
function isRenderableAssistantMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const msg = message as { role?: unknown; content?: unknown };
  if (msg.role !== "assistant") return false;
  if (typeof msg.content === "string") {
    return msg.content.trim().length > 0;
  }
  if (!Array.isArray(msg.content)) return false;
  for (const block of msg.content) {
    if (!block || typeof block !== "object") continue;
    const candidate = block as {
      type?: unknown;
      text?: unknown;
      thinking?: unknown;
    };
    if (candidate.type === "toolCall") return true;
    if (
      candidate.type === "text" &&
      typeof candidate.text === "string" &&
      candidate.text.trim().length > 0
    ) {
      return true;
    }
    if (
      candidate.type === "thinking" &&
      typeof candidate.thinking === "string" &&
      candidate.thinking.trim().length > 0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extract the real persisted row `messageId` referenced by an emitted AG-UI
 * event, normalizing reasoning sub-block ids (`${assistantId}-reason` ->
 * `assistantId`) so the turn post-condition only checks persisted DB rows.
 */
function normalizeRealRowMessageId(event: AguiEvent): string | undefined {
  switch (event.type) {
    case EventType.TEXT_MESSAGE_START:
    case EventType.TEXT_MESSAGE_CONTENT:
    case EventType.TEXT_MESSAGE_END:
    case EventType.TEXT_MESSAGE_CHUNK:
    case EventType.TOOL_CALL_RESULT:
      return event.messageId.length > 0 ? event.messageId : undefined;
    case EventType.REASONING_MESSAGE_CHUNK:
      return event.messageId.length > 0
        ? assistantIdFromReasoningId(event.messageId)
        : undefined;
    case EventType.TOOL_CALL_START:
      return event.parentMessageId && event.parentMessageId.length > 0
        ? event.parentMessageId
        : undefined;
    case EventType.RUN_STARTED:
    case EventType.RUN_FINISHED:
    case EventType.RUN_ERROR:
    case EventType.MESSAGES_SNAPSHOT:
    case EventType.TOOL_CALL_ARGS:
    case EventType.TOOL_CALL_END:
    case EventType.STEP_STARTED:
    case EventType.STEP_FINISHED:
    case EventType.CUSTOM:
      return undefined;
    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      return undefined;
    }
  }
}

export interface SnapshotMessage {
  id?: string;
  role: string;
  content?: unknown;
  toolCalls?: unknown;
  toolCallId?: string;
  name?: string;
}

function normalizeSnapshotMessages(messages: SnapshotMessage[] | undefined): SnapshotMessage[] {
  return (messages ?? [])
    .filter(
      (message): message is SnapshotMessage =>
        typeof message === "object" &&
        message !== null &&
        typeof message.role === "string",
    )
    .map((message, index) => ({
      id: typeof message.id === "string" ? message.id : `snapshot-${index}`,
      role: message.role,
      content: message.content ?? "",
      ...(Array.isArray(message.toolCalls) ? { toolCalls: message.toolCalls } : {}),
      ...(typeof message.toolCallId === "string" ? { toolCallId: message.toolCallId } : {}),
      ...(typeof message.name === "string" ? { name: message.name } : {}),
    }));
}

export interface TurnFinalizerDeps {
  entry: SessionEntry;
  runId: string;
  turnBaseline: GitFileState | null;
  projectsRoot?: string;
  getLastRenderableAssistantId: () => string | undefined;
  sessionManager?: {
    appendCustomEntry?: (customType: string, data?: unknown) => string;
  };
  aguiEventCounts: Record<string, number>;
  onEventAppended?: () => void;
  verifyPostcondition?: (terminalEvent: AguiEvent) => void;
  captureGitState?: (cwd: string) => Promise<GitFileState | null>;
  diffFiles?: (before: GitFileState | null, after: GitFileState | null) => TurnChangedFile[];
}

export interface TurnFinalizer {
  finalizeTurn: (terminalEvent: AguiEvent) => Promise<void>;
  getFlush: () => Promise<void> | undefined;
}

/**
 * Builds the single-shot, serialized turn finalizer latch.
 *
 * Once `finalizeTurn` is entered, `finalizeStarted` stays `true` permanently —
 * even if git diff capture, diffing, or `appendCustomEntry("turn_files", ...)`
 * throws. Any error in the turn-files path is logged as a warning
 * (`session.turn_files_failed`), the single `terminalEvent` is still appended
 * to `SessionEventLog`, and concurrent or later callers await the same flush
 * instead of appending a second terminal event.
 */
export function createTurnFinalizer(deps: TurnFinalizerDeps): TurnFinalizer {
  const {
    entry,
    runId,
    turnBaseline,
    projectsRoot,
    getLastRenderableAssistantId,
    sessionManager,
    aguiEventCounts,
    onEventAppended,
    verifyPostcondition,
    captureGitState = captureGitFileState,
    diffFiles = diffTurnFiles,
  } = deps;
  const log = getTraceLogger("worker");
  const { sessionId } = entry;
  let terminalFlush: Promise<void> | undefined;
  let finalizeStarted = false;

  const finalizeTurn = (terminalEvent: AguiEvent): Promise<void> => {
    // True one-way latch: only the first terminal of a turn may be appended.
    // Concurrent or subsequent callers (e.g. a fallback terminal path) await
    // the same flush instead of appending a second terminal — a double
    // terminal in the event log poisons every later reconnect ("The run has
    // already finished with 'RUN_FINISHED'").
    if (finalizeStarted) return terminalFlush ?? Promise.resolve();
    finalizeStarted = true;
    const flush = (async () => {
      try {
        const lastRenderableAssistantId = getLastRenderableAssistantId();
        if (turnBaseline && lastRenderableAssistantId) {
          const cwd = projectsRoot ? sessionCwd(entry, projectsRoot) : null;
          const after = cwd ? await captureGitState(cwd) : null;
          const files = diffFiles(turnBaseline, after);
          if (files.length > 0) {
            const payload = {
              runId,
              assistantMessageId: lastRenderableAssistantId,
              files,
            } satisfies TurnFilesCustomEntryData;
            sessionManager?.appendCustomEntry?.(TURN_FILES_CUSTOM_TYPE, payload);
            appendAguiEvent(
              entry,
              {
                type: EventType.CUSTOM,
                name: FILES_CHANGED_EVENT,
                value: payload,
                timestamp: Date.now(),
              },
              aguiEventCounts,
            );
            onEventAppended?.();
          }
        }
      } catch (err) {
        log.warn("session.turn_files_failed", { sessionId, runId, error: String(err) });
      }
      verifyPostcondition?.(terminalEvent);
      appendAguiEvent(entry, terminalEvent, aguiEventCounts);
      onEventAppended?.();
    })();
    terminalFlush = flush;
    return flush;
  };

  return {
    finalizeTurn,
    getFlush: () => terminalFlush,
  };
}

/**
 * The per-turn configuration of the one collector. Every difference between a
 * parent Turn and a Subagent run is fixed here by the caller at instantiation;
 * the collector never inspects the entry to guess which kind of run it owns.
 */
export interface TurnCollectorOptions {
  /** Session whose Pi events are collected (a parent or a Subagent entry). */
  entry: SessionEntry;
  runId: string;
  /** Raw prompt text: the client's turn for a parent, the task for a Subagent. */
  prompt: string;
  /** Client message snapshot; Subagents have none. */
  messages?: SnapshotMessage[];
  /**
   * Explicit emission policy. The dedicated Subagent view starts from
   * `getSessionSnapshot`, so a `MESSAGES_SNAPSHOT` in its run log would be
   * redundant: `runSubagent` fixes this to false at instantiation.
   */
  emitMessagesSnapshot: boolean;
  /** Inline attached files, expand skill commands and carry images to Pi. */
  expandPrompt: boolean;
  /** Git baseline for the files-changed diff; null disables the diff. */
  turnBaseline: GitFileState | null;
  /** Root used to resolve the diff's cwd; only needed with a baseline. */
  projectsRoot?: string;
  /** Validated/normalized comments for this Turn (empty when none). */
  comments?: readonly PlannedComment[];
}

export type TurnOutcome =
  | { status: "complete" }
  | { status: "error"; error: unknown };

export interface TurnCollector {
  /**
   * Resolves once the terminal event is in the log. Never rejects: a failing
   * `session.prompt` closes the log with `RUN_ERROR` and resolves with an
   * error outcome the caller can report.
   */
  readonly finished: Promise<TurnOutcome>;
  /** Idempotent unsubscribe, safe to call from a caller's `finally` block. */
  stop(): void;
}

/**
 * One run collector for both parent Turns and Subagent runs. Instantiated per
 * turn by `TurnRunner.sendPrompt` and `CodingAgentWorkspace.runSubagent`.
 *
 * It owns the whole run envelope: the Pi subscription, AG-UI translation,
 * message snapshot, files-changed diff, serialized terminal append and the
 * `session.prompt` promise. Because it owns that promise, a Subagent whose
 * prompt throws also closes its log with `RUN_ERROR` — the cloned subagent
 * collector could not see the failure.
 */
export function startTurnCollector(options: TurnCollectorOptions): TurnCollector {
  const {
    entry,
    runId,
    prompt,
    messages,
    emitMessagesSnapshot,
    expandPrompt,
    turnBaseline,
    projectsRoot,
    comments = [],
  } = options;
  const log = getTraceLogger("worker");
  const { sessionId, runtime } = entry;

  // The Worker is the sole generator of persisted message primary keys: mint
  // `promptUserId` here, preserving the client's attachment/image content while
  // discarding any ephemeral client-local id (`optimistic-...`).
  const promptUserId = crypto.randomUUID();
  const clientMessages = normalizeSnapshotMessages(messages);
  const lastClientMessage = clientMessages[clientMessages.length - 1];
  const userTail: SnapshotMessage[] =
    lastClientMessage && lastClientMessage.role === "user"
      ? [{ ...lastClientMessage, id: promptUserId }]
      : [{ id: promptUserId, role: "user", content: prompt }];
  // Transcript-level history, not the LLM context: after a compaction
  // `session.messages` has already collapsed the pre-compaction turns into a
  // summary, and a snapshot built from it would erase them from the UI.
  const snapshotMessages = emitMessagesSnapshot
    ? [...projectBranchTranscript(runtime.session).messages, ...userTail]
    : [];

  const plannedComments = comments;
  const commentInputs = commentInputsFromPlan(plannedComments);
  const commentBlocks = plannedComments.map(composeCommentBlock);
  const basePrepared: PreparedPrompt = expandPrompt
    ? new PromptAssembler({
        skills: runtime.session.resourceLoader?.getSkills().skills ?? [],
      }).prepareClientPrompt(prompt, userTail[0]?.content)
    : { text: prompt, images: [], docCount: 0, clientPromptText: prompt };
  // Comments are composed after `/skill:` expansion and attachment inlining,
  // keeping `clientPromptText` as the raw user prompt.
  const prepared: PreparedPrompt =
    commentBlocks.length > 0
      ? { ...basePrepared, text: appendCommentBlocks(basePrepared.text, commentBlocks) }
      : basePrepared;

  const sessionManager = runtime.session.sessionManager;
  const identity = getSessionMessageIdentity(sessionManager);
  // Register unconditionally for both parent sessions and Subagents so the
  // message-identity extension stamps `promptUserId`, `clientPromptText` and
  // normalized `commentInputs` on the turn's initial user message before
  // persistence.
  identity?.setPendingPromptUser(
    promptUserId,
    prepared.clientPromptText,
    commentInputs.length > 0 ? commentInputs : undefined,
  );
  if (plannedComments.length > 0) {
    setActiveTurnComments(
      sessionManager,
      createActiveTurnComments(
        promptUserId,
        plannedComments.map((comment) => ({
          threadId: comment.threadId,
          anchorLabel: comment.anchorLabel,
        })),
      ),
    );
  }

  log.info("session.prompt", {
    sessionId,
    runId,
    promptLength: prepared.text.length,
    imageCount: prepared.images.length,
    docCount: prepared.docCount,
    historyMessageCount: messages?.length ?? 0,
    commentCount: plannedComments.length,
  });
  const startSeq = ensureEventLog(entry).lastSeq + 1;
  const translator = new PiToAguiTranslator({ threadId: sessionId, runId, identity });
  const piEventCounts: Record<string, number> = {};
  const aguiEventCounts: Record<string, number> = {};
  const emittedMessageIds = new Set<string>();
  const completedMessageIds = new Set<string>();
  const recordEmittedEvent = (aguiEvent: AguiEvent) => {
    const realId = normalizeRealRowMessageId(aguiEvent);
    if (realId) emittedMessageIds.add(realId);
  };
  let appendedAguiEventCount = 0;
  let snapshotAppended = false;
  let runStartedEmitted = false;
  let pendingTerminalEvent: AguiEvent | undefined;
  let lastRenderableAssistantId: string | undefined;
  let currentStreamedAssistantId: string | undefined;
  let currentStreamedHasRenderableContent = false;
  let collectorClosed = false;

  const emitCommentThreadsTurnStarted = (userMessageId: string) => {
    if (plannedComments.length === 0) return;
    // The user message may already be in the branch (in-memory test doubles)
    // or not yet persisted (Pi appends after `session.subscribe`); applying the
    // known normalized inputs is idempotent and yields the full current list.
    const threads = projectBranchTranscript(runtime.session).commentThreads;
    if (commentInputs.length > 0) {
      applyCommentInputs(threads, commentInputs, promptUserId);
    }
    const activeTurnThreadIds = Array.from(
      new Set(plannedComments.map((comment) => comment.threadId)),
    );
    const customEvent: AguiEvent = {
      type: EventType.CUSTOM,
      name: CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT,
      value: { userMessageId, threads, activeTurnThreadIds },
      timestamp: Date.now(),
    };
    appendAguiEvent(entry, customEvent, aguiEventCounts);
    appendedAguiEventCount += 1;
  };

  const verifyTurnMessageIdentityPostcondition = (terminalEvent: AguiEvent) => {
    if (emittedMessageIds.size === 0) return;
    try {
      const persistedIds = collectBranchMessageIds(runtime.session);
      if (!persistedIds) return;
      const missingMessageIds: string[] = [];
      for (const id of emittedMessageIds) {
        if (!persistedIds.has(id)) {
          missingMessageIds.push(id);
        }
      }
      if (missingMessageIds.length === 0) return;

      const payload = {
        sessionId,
        runId,
        terminalType: terminalEvent.type,
        missingMessageIds,
        emittedCount: emittedMessageIds.size,
        persistedCount: persistedIds.size,
      };
      if (terminalEvent.type === EventType.RUN_FINISHED) {
        log.error("session.turn_message_identity_mismatch", payload);
      } else {
        log.warn("session.turn_message_identity_mismatch", {
          ...payload,
          incompleteMessageIds: missingMessageIds.filter(
            (id) => !completedMessageIds.has(id),
          ),
        });
      }
    } catch (err) {
      log.warn("session.turn_postcondition_failed", {
        sessionId,
        runId,
        error: String(err),
      });
    }
  };

  const { finalizeTurn, getFlush } = createTurnFinalizer({
    entry,
    runId,
    turnBaseline,
    projectsRoot,
    getLastRenderableAssistantId: () => lastRenderableAssistantId,
    sessionManager,
    aguiEventCounts,
    onEventAppended: () => {
      appendedAguiEventCount += 1;
    },
    verifyPostcondition: verifyTurnMessageIdentityPostcondition,
  });

  const logCollectorSummary = (reason: string) => {
    if (collectorClosed) return;
    collectorClosed = true;
    log.info("session.prompt_collector_summary", {
      sessionId,
      runId,
      reason,
      piEventCounts,
      aguiEventCounts,
      appendedAguiEventCount,
      eventLogLastSeq: ensureEventLog(entry).lastSeq,
      translator: translator.getDiagnostics(),
    });
  };

  const unsubscribe = runtime.session.subscribe((rawEvent) => {
    const event = rawEvent as CodingAgentEvent;
    incrementCount(piEventCounts, event.type);
    if (event.type === "message_update") {
      const ame = event.assistantMessageEvent as { type?: string } | undefined;
      log.debug("pi.event", {
        type: event.type,
        deltaType: ame?.type,
      });
    } else {
      log.debug("pi.event", { type: event.type });
    }

    if (event.type === "message_start" && event.message?.role === "assistant") {
      currentStreamedAssistantId = undefined;
      currentStreamedHasRenderableContent = false;
    }

    if (event.type === "message_end") {
      const endedId = readMessageId(event.message);
      if (endedId) {
        completedMessageIds.add(endedId);
      }
      if (event.message?.role === "assistant") {
        const assistantId = endedId ?? currentStreamedAssistantId;
        const hasExplicitContent =
          event.message !== undefined &&
          event.message !== null &&
          typeof event.message === "object" &&
          "content" in event.message &&
          event.message.content !== undefined;
        const renderable = hasExplicitContent
          ? isRenderableAssistantMessage(event.message)
          : currentStreamedHasRenderableContent;
        if (renderable && assistantId) {
          lastRenderableAssistantId = assistantId;
        }
        currentStreamedAssistantId = undefined;
        currentStreamedHasRenderableContent = false;
      }
      if (event.message?.role === "user" && endedId && endedId !== promptUserId) {
        // A queued message delivered mid-turn (followUp at end-of-turn,
        // steer before the next request). The run stays open under the same
        // runId: surface it incrementally so the transcript shows it inside
        // the active turn. Never a MESSAGES_SNAPSHOT here — replacing the
        // message list would wipe the assistant deltas the client already
        // applied from the stream.
        const injectedText = extractUserMessageText(event.message?.content);
        if (injectedText.length > 0) {
          for (const aguiEvent of translator.userMessageEvents(endedId, injectedText)) {
            recordEmittedEvent(aguiEvent);
            appendAguiEvent(entry, aguiEvent, aguiEventCounts);
            appendedAguiEventCount += 1;
          }
        }
      }
      if (event.message?.role === "user" && endedId && endedId === promptUserId) {
        emitCommentThreadsTurnStarted(endedId);
      }
    }

    const aguiEvents = translator.translate(event);
    for (const aguiEvent of aguiEvents) {
      if (isTerminal(aguiEvent)) {
        // Defer finalization until `runtime.session.prompt()` settles. In Pi
        // 1.10+, `_handlePostAgentRun()` runs after `agent_end` and may trigger
        // overflow-compaction recovery (`agent_end` carries `willRetry: false`
        // for context overflow / recoverable length, then `_checkCompaction`
        // compacts and calls `agent.continue()`), threshold compaction, or
        // `agent_before_settle` continuations. Holding the terminal prevents
        // closing the Turn prematurely or racing `appendCustomEntry("turn_files")`
        // against auto-compaction.
        pendingTerminalEvent = aguiEvent;
        continue;
      }
      if (aguiEvent.type === EventType.RUN_STARTED) {
        if (runStartedEmitted) {
          // Pi resumed the same Turn (e.g. overflow-compaction retry or
          // before-settle continuation): clear the held terminal and suppress
          // the duplicate RUN_STARTED.
          pendingTerminalEvent = undefined;
          continue;
        }
        runStartedEmitted = true;
      }
      if (
        aguiEvent.type === EventType.TEXT_MESSAGE_CHUNK &&
        aguiEvent.role === "assistant"
      ) {
        currentStreamedAssistantId = aguiEvent.messageId;
        if (aguiEvent.delta.trim().length > 0) {
          currentStreamedHasRenderableContent = true;
        }
      } else if (aguiEvent.type === EventType.REASONING_MESSAGE_CHUNK) {
        const normalized = normalizeRealRowMessageId(aguiEvent);
        if (normalized) {
          currentStreamedAssistantId = normalized;
          if (aguiEvent.delta.trim().length > 0) {
            currentStreamedHasRenderableContent = true;
          }
        }
      } else if (
        aguiEvent.type === EventType.TOOL_CALL_START &&
        aguiEvent.parentMessageId
      ) {
        currentStreamedAssistantId = aguiEvent.parentMessageId;
        currentStreamedHasRenderableContent = true;
      }
      recordEmittedEvent(aguiEvent);
      appendAguiEvent(entry, aguiEvent, aguiEventCounts);
      appendedAguiEventCount += 1;
      if (
        emitMessagesSnapshot &&
        !snapshotAppended &&
        aguiEvent.type === EventType.RUN_STARTED
      ) {
        appendAguiEvent(
          entry,
          {
            type: EventType.MESSAGES_SNAPSHOT,
            messages: snapshotMessages,
            timestamp: Date.now(),
          },
          aguiEventCounts,
        );
        appendedAguiEventCount += 1;
        snapshotAppended = true;
        emittedMessageIds.add(promptUserId);
      }
    }
    if (isSyncPoint(event)) {
      entry.snapshotCursorSeq = ensureEventLog(entry).lastSeq;
    }
  });

  entry.activeRun = {
    runId,
    startSeq,
    unsubscribe,
    sawTerminal: false,
  };

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    identity?.resetTurn();
    clearActiveTurnComments(sessionManager);
  };

  let resolveFinished!: (outcome: TurnOutcome) => void;
  const finished = new Promise<TurnOutcome>((resolve) => {
    resolveFinished = resolve;
  });

  // A parent turn's HTTP request retains the run's trace sink; a Subagent run
  // has no request-scoped sink, so this is an inert no-op there.
  const releaseTurnSink = retainTraceSink(runId);
  const promptStop = log.startTimer("session.prompt_execution");

  void (async () => {
    let failed = false;
    let error: unknown;
    try {
      try {
        await runtime.session.prompt(
          prepared.text,
          prepared.images.length > 0 ? { images: prepared.images } : undefined,
        );
      } finally {
        promptStop();
      }
      log.info("session.prompt_complete", { sessionId, runId });
      await getFlush();
      if (!entry.activeRun?.sawTerminal) {
        await finalizeTurn(
          pendingTerminalEvent ?? {
            type: EventType.RUN_FINISHED,
            threadId: sessionId,
            runId,
            timestamp: Date.now(),
          },
        );
      }
    } catch (err) {
      failed = true;
      error = err;
      log.error("session.prompt_error", { sessionId, runId, message: String(err) });
      await getFlush();
      if (!entry.activeRun?.sawTerminal) {
        await finalizeTurn({
          type: EventType.RUN_ERROR,
          threadId: sessionId,
          runId,
          message: String(err),
          timestamp: Date.now(),
        });
      }
    }
    stop();
    entry.activeRun = undefined;
    logCollectorSummary(failed ? "error" : "complete");
    await releaseTurnSink();
    resolveFinished(failed ? { status: "error", error } : { status: "complete" });
  })();

  return { finished, stop };
}
