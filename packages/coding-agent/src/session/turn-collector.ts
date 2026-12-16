import { readFileSync } from "node:fs";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import { getTraceLogger, retainTraceSink } from "tracing";
import { PiToAguiTranslator } from "../agui/pi-to-agui-translator";
import {
  AguiEventType as EventType,
  FILES_CHANGED_EVENT,
  isSyncPoint,
  isTerminal,
  type AguiEvent,
} from "../agui/agui-event";
import {
  extractUserMessageText,
  projectBranchTranscript,
} from "../agui/branch-transcript-projector";
import {
  getSessionMessageIdentity,
  readMessageId,
  readPersistedMessageId,
  type PersistedMessageEntryLike,
} from "./message-identity";
import {
  extractUserContentParts,
  inlineAttachedFiles,
} from "../runtime/attached-files";
import type { CodingAgentEvent } from "../index";
import {
  type SessionEntry,
  appendAguiEvent,
  ensureEventLog,
  incrementCount,
  sessionCwd,
} from "./session-entry";
import { captureGitFileState, diffTurnFiles, type GitFileState } from "./turn-git-state";

const REASONING_SUFFIX = "-reason";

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
    case EventType.REASONING_MESSAGE_CHUNK: {
      const id = event.messageId;
      if (id.length === 0) return undefined;
      return id.endsWith(REASONING_SUFFIX) && id.length > REASONING_SUFFIX.length
        ? id.slice(0, -REASONING_SUFFIX.length)
        : id;
    }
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

const LEADING_SKILL_COMMANDS =
  /^((?:\/skill:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:[ \t]+|(?=\r?\n|$)))+)([\s\S]*)$/;
const SKILL_NAME = /\/skill:([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)/g;

function expandLeadingSkillCommands(runtime: SessionEntry["runtime"], text: string): string {
  const match = text.match(LEADING_SKILL_COMMANDS);
  if (!match) return text;

  const availableSkills = runtime.session.resourceLoader.getSkills().skills;
  const names = Array.from(match[1]!.matchAll(SKILL_NAME), (command) => command[1]!);
  const blocks = names.map((name) => {
    const skill = availableSkills.find((candidate) => candidate.name === name);
    if (!skill) {
      throw new Error(`Unknown skill: ${name}`);
    }
    const content = readFileSync(skill.filePath, "utf8");
    const body = stripFrontmatter(content).trim();
    return `<skill name="${skill.name}" location="${skill.filePath}">
References are relative to ${skill.baseDir}.

${body}
</skill>`;
  });
  const userText = match[2]!.replace(/^\s+/, "");
  return userText ? `${blocks.join("\n\n")}\n\n${userText}` : blocks.join("\n\n");
}

interface PiImage {
  type: "image";
  data: string;
  mimeType: string;
}

interface PreparedPrompt {
  text: string;
  images: PiImage[];
  docCount: number;
  /** Original client text, stamped onto Pi's user message for later snapshots. */
  clientPromptText: string;
}

function prepareClientPrompt(
  runtime: SessionEntry["runtime"],
  prompt: string,
  clientContent: unknown,
): PreparedPrompt {
  const extracted = extractUserContentParts(clientContent ?? prompt);
  const inlinedText = inlineAttachedFiles(extracted.text, extracted.docs);
  const unexpandedPromptText =
    inlinedText.length > 0 ? inlinedText : extracted.images.length > 0 ? " " : prompt;
  const text = expandLeadingSkillCommands(runtime, unexpandedPromptText);
  const images = extracted.images.map((img): PiImage => ({
    type: "image",
    data: img.data,
    mimeType: img.mimeType,
  }));
  return {
    text,
    images,
    docCount: extracted.docs.length,
    clientPromptText: extracted.text,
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

  const prepared: PreparedPrompt = expandPrompt
    ? prepareClientPrompt(runtime, prompt, userTail[0]?.content)
    : { text: prompt, images: [], docCount: 0, clientPromptText: prompt };

  const sessionManager = (
    runtime.session as unknown as {
      sessionManager?: {
        getBranch?: () => ReadonlyArray<{ type: string } & PersistedMessageEntryLike>;
      };
    }
  ).sessionManager;
  const identity = getSessionMessageIdentity(sessionManager as never);
  // Register unconditionally for both parent sessions and Subagents so the
  // message-identity extension stamps `promptUserId` and `clientPromptText` on
  // the turn's initial user message before persistence.
  identity?.setPendingPromptUser(promptUserId, prepared.clientPromptText);

  log.info("session.prompt", {
    sessionId,
    runId,
    promptLength: prepared.text.length,
    imageCount: prepared.images.length,
    docCount: prepared.docCount,
    historyMessageCount: messages?.length ?? 0,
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
  let collectorClosed = false;
  let terminalFlush: Promise<void> | undefined;
  let finalizeStarted = false;

  const verifyTurnMessageIdentityPostcondition = (terminalEvent: AguiEvent) => {
    if (emittedMessageIds.size === 0) return;
    if (!sessionManager || typeof sessionManager.getBranch !== "function") return;
    try {
      const branch = sessionManager.getBranch();
      const persistedIds = new Set<string>();
      for (const branchEntry of branch) {
        if (branchEntry && branchEntry.type === "message") {
          persistedIds.add(readPersistedMessageId(branchEntry));
        }
      }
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

  const finalizeTurn = (terminalEvent: AguiEvent): Promise<void> => {
    // Idempotent and serialized: only the first terminal of a turn may be
    // appended. Concurrent callers (e.g. a translator terminal racing the
    // prompt-promise fallback) await the same flush instead of appending a
    // second terminal — a double terminal in the event log poisons every
    // later reconnect ("The run has already finished with 'RUN_FINISHED'").
    if (finalizeStarted) return terminalFlush ?? Promise.resolve();
    finalizeStarted = true;
    const flush = (async () => {
      try {
        if (turnBaseline) {
          const cwd = projectsRoot ? sessionCwd(entry, projectsRoot) : null;
          const after = cwd ? await captureGitFileState(cwd) : null;
          const files = diffTurnFiles(turnBaseline, after);
          if (files.length > 0) {
            appendAguiEvent(
              entry,
              {
                type: EventType.CUSTOM,
                name: FILES_CHANGED_EVENT,
                value: { runId, files },
                timestamp: Date.now(),
              },
              aguiEventCounts,
            );
            appendedAguiEventCount += 1;
          }
        }
      } catch (err) {
        finalizeStarted = false;
        log.warn("session.turn_files_failed", { sessionId, runId, error: String(err) });
      }
      verifyTurnMessageIdentityPostcondition(terminalEvent);
      appendAguiEvent(entry, terminalEvent, aguiEventCounts);
      appendedAguiEventCount += 1;
    })();
    terminalFlush = flush;
    return flush;
  };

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

    if (event.type === "message_end") {
      const endedId = readMessageId(event.message);
      if (endedId) {
        completedMessageIds.add(endedId);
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
    }

    const aguiEvents = translator.translate(event);
    for (const aguiEvent of aguiEvents) {
      if (isTerminal(aguiEvent)) {
        void finalizeTurn(aguiEvent);
        continue;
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
      await terminalFlush;
      if (!entry.activeRun?.sawTerminal) {
        await finalizeTurn({
          type: EventType.RUN_FINISHED,
          threadId: sessionId,
          runId,
          timestamp: Date.now(),
        });
      }
    } catch (err) {
      failed = true;
      error = err;
      log.error("session.prompt_error", { sessionId, runId, message: String(err) });
      await terminalFlush;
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
