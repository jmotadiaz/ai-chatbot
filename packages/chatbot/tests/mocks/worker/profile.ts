/**
 * The Test Environment's Coding Agent Worker as a scenario profile: the answers
 * the Chatbot's Playwright journeys see (ADR 0016 §4 — protocol scenarios belong
 * to the provider, journeys belong to the Chatbot).
 *
 * The responders are entries of the provider-owned toolkit
 * (`coding-agent/testing`): `createWorkerScenario` collects them and
 * `startWorkerScenarioServer` renders them on `:3017`. Nothing of the protocol —
 * statuses, the JSON-RPC envelope, the ndjson framing — is written here.
 *
 * Two things to keep in mind when adding a journey:
 *
 * 1. **Answers derive from the request.** The prompt's text picks the fixture
 *    (`artifact`, `list files`, `long task`), exactly like the Model Gateway
 *    profile picks its reply from the model id. There is no global response
 *    queue and no execution counter, so journeys running in parallel workers
 *    cannot consume each other's answers.
 * 2. **Per-session state is what the real worker keeps.** Only a snapshot and a
 *    resume cursor need memory: the transcript a reload replays, the cursor
 *    epoch and whether a turn is still running worker-side. It is keyed by
 *    `sessionId`, the value every RPC already carries, so one journey's session
 *    never sees another's state.
 */

import { CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT } from "coding-agent/agui/event";
import {
  emptyPendingQueues,
  RpcErrorCode,
  type CommentThread,
  type OutgoingComment,
} from "coding-agent/protocol";
import {
  loggedFrames,
  rpcErrorReply,
  rpcResult,
  rpcStream,
  type WorkerScenarioReply,
  type WorkerScenarioResponder,
  type WorkerStreamFrame,
} from "coding-agent/testing";

// ---------------------------------------------------------------------------
// Fixtures the journeys assert on
// ---------------------------------------------------------------------------

/** Answer of a plain turn (a journey that just sends a message). */
export const HELLO_TEXT = "Hello from the scenario server";

/** Markdown link the artifact journey clicks (published by `publish_artifact`). */
export const ARTIFACT_NAME = "e2e-artifact";

/** Tool calls the grouping journey turns into ReAct Cycles. */
export const LIST_FILES_TOOL_CALLS = [
  { toolCallId: "tc-1", toolName: "bash", args: '{"command":"ls"}' },
  { toolCallId: "tc-2", toolName: "view_file", args: '{"path":"README.md"}' },
] as const;

/**
 * Prompt marker of a turn the worker keeps running after the run stream ends:
 * the visible Turn is over (the composer is idle) while the worker still owns
 * it. That divergence is what the two error journeys need — a Message Edit the
 * worker must refuse, and a cursor from an epoch that a restart invalidated.
 */
export const LONG_TASK_MARKER = "long task";

/** Text the "long task" turn streams before the worker keeps it running. */
export const LONG_TASK_TEXT = "Working on the long task";

/** Assistant answer the snapshot replays after the simulated worker restart. */
export const RESTART_RECOVERY_TEXT = "Recovered after the worker restart";

/** The worker's own Message Edit refusal, verbatim (ticket 04). */
export const MESSAGE_EDIT_REJECTED = "Cannot edit a message while the agent is running";

/** The worker's own stale-cursor refusal, verbatim (ADR 0007/0016). */
export const CURSOR_EPOCH_MISMATCH = "Cursor epoch mismatch";

/** Prefix of the agent reply written into each commented thread. */
export const COMMENT_REPLY_PREFIX = "Reply about: ";

/** Final chat summary of a comment turn (kept brief, spec D4). */
export const COMMENT_SUMMARY_TEXT = "I replied to your comments in their threads.";

/**
 * Holds the agent reply back so the UI's `Replying…` status is observable,
 * exactly like a real model thinking between the tool call and its result.
 */
export const COMMENT_REPLY_DELAY_MS = 1200;

const COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE =
  "Cannot resolve a comment thread while the agent is running";

// ---------------------------------------------------------------------------
// Per-session state
// ---------------------------------------------------------------------------

interface SnapshotToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface SnapshotMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: SnapshotToolCall[];
  toolCallId?: string;
}

interface SessionState {
  /** Project the session belongs to, learnt from `initializeSession`. */
  project: string;
  /** Incarnation of the worker's event log, as the client's cursor knows it. */
  epoch: string;
  /** Highest sequence number written to the log so far. */
  seq: number;
  /** The worker still owns a turn (it may outlive the run stream). */
  running: boolean;
  /** The next `connectToSession` is the reconnect after a worker restart. */
  restartPending: boolean;
  /** Transcript a `getSessionSnapshot` replays. */
  messages: SnapshotMessage[];
  /** Turns answered so far, so message ids never repeat within a session. */
  turns: number;
  /** Restarts simulated for this session; the epoch names the incarnation. */
  restarts: number;
  /** Active-branch Comment Threads projected for `getSessionSnapshot`. */
  commentThreads: CommentThread[];
  /** Monotonic logical clock for thread message timestamps. */
  clock: number;
}

const sessions = new Map<string, SessionState>();
const EPOCH_PREFIX = "scenario-epoch";

function stateOf(sessionId: string): SessionState {
  const existing = sessions.get(sessionId);
  if (existing) return existing;
  const created: SessionState = {
    project: "ai-chatbot",
    epoch: `${EPOCH_PREFIX}-1`,
    seq: 0,
    running: false,
    restartPending: false,
    messages: [],
    turns: 0,
    restarts: 0,
    commentThreads: [],
    clock: 1_700_000_000_000,
  };
  sessions.set(sessionId, created);
  return created;
}

function nextTimestamp(state: SessionState): number {
  state.clock += 1;
  return state.clock;
}

function cloneThreads(threads: readonly CommentThread[]): CommentThread[] {
  return threads.map((thread) => structuredClone(thread));
}

function paramsOf(params: unknown): Record<string, unknown> {
  return (params ?? {}) as Record<string, unknown>;
}

function sessionIdOf(params: unknown): string {
  const sessionId = paramsOf(params).sessionId;
  return typeof sessionId === "string" ? sessionId : "scenario-session";
}

function promptOf(params: unknown): string {
  const prompt = paramsOf(params).prompt;
  return typeof prompt === "string" ? prompt : "";
}

function outgoingCommentsOf(params: unknown): OutgoingComment[] {
  const comments = paramsOf(params).comments;
  return Array.isArray(comments) ? (comments as OutgoingComment[]) : [];
}

/**
 * One Turn carrying structured comments (spec D2/D4/D5): echoes the user
 * message in `MESSAGES_SNAPSHOT`, emits the single new `CUSTOM` event, then one
 * `reply_to_comment` tool call per touched thread and a brief final summary.
 * Persists the projected threads and messages so reloads answered by
 * `getSessionSnapshot` agree with the live stream.
 */
function commentTurnEvents(
  state: SessionState,
  sessionId: string,
  prompt: string,
  comments: readonly OutgoingComment[],
  runId: string,
  turn: number,
): Array<{ type: string; [key: string]: unknown }> {
  const userMessageId = `user-${turn}`;
  const touched: Array<{ thread: CommentThread; text: string }> = [];
  const touchedIds: string[] = [];

  comments.forEach((comment, index) => {
    if ("anchor" in comment) {
      const threadId = `ct-${userMessageId}-${index}`;
      const thread: CommentThread = {
        id: threadId,
        anchor: structuredClone(comment.anchor),
        resolved: false,
        messages: [
          {
            id: `cm-${threadId}-0`,
            author: "user",
            text: comment.text,
            userMessageId,
            timestamp: nextTimestamp(state),
          },
        ],
      };
      state.commentThreads.push(thread);
      touched.push({ thread, text: comment.text });
      touchedIds.push(thread.id);
      return;
    }
    const thread = state.commentThreads.find(
      (candidate) => candidate.id === comment.threadId,
    );
    if (!thread) return;
    thread.resolved = false;
    thread.messages.push({
      id: `cm-${thread.id}-${thread.messages.length}`,
      author: "user",
      text: comment.text,
      userMessageId,
      timestamp: nextTimestamp(state),
    });
    touched.push({ thread, text: comment.text });
    touchedIds.push(thread.id);
  });

  const activeTurnThreadIds = Array.from(new Set(touchedIds));
  const threadsAtStart = cloneThreads(state.commentThreads);
  state.messages.push({ id: userMessageId, role: "user", content: prompt });
  const snapshotMessages = structuredClone(state.messages);

  const events: Array<{ type: string; [key: string]: unknown }> = [
    { type: "RUN_STARTED", threadId: sessionId, runId },
    { type: "MESSAGES_SNAPSHOT", messages: snapshotMessages },
    {
      type: "CUSTOM",
      name: CODING_AGENT_COMMENT_THREADS_TURN_STARTED_EVENT,
      value: { userMessageId, threads: threadsAtStart, activeTurnThreadIds },
    },
  ];

  const assistantToolsId = `assistant-${turn}-tools`;
  const summaryId = `assistant-${turn}`;
  const toolCalls: SnapshotToolCall[] = [];
  const toolMessages: SnapshotMessage[] = [];

  touched.forEach(({ thread, text }, index) => {
    const toolCallId = `tc-reply-${turn}-${index}`;
    const replyText = `${COMMENT_REPLY_PREFIX}${text}`;
    const args = JSON.stringify({ threadId: thread.id, text: replyText });
    const stepName = `tool:reply_to_comment:${toolCallId}`;
    const resultId = `tool-${turn}-${index}`;
    const confirmation = `Reply recorded for comment thread ${thread.id}.`;
    events.push(
      {
        type: "TOOL_CALL_START",
        toolCallId,
        toolCallName: "reply_to_comment",
        parentMessageId: assistantToolsId,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: args },
      { type: "TOOL_CALL_END", toolCallId },
      { type: "STEP_STARTED", stepName, rawEvent: { toolCallId } },
      {
        type: "TOOL_CALL_RESULT",
        messageId: resultId,
        toolCallId,
        role: "tool",
        content: confirmation,
      },
      {
        type: "STEP_FINISHED",
        stepName,
        rawEvent: { toolCallId, isError: false },
      },
    );
    toolCalls.push({
      id: toolCallId,
      type: "function",
      function: { name: "reply_to_comment", arguments: args },
    });
    toolMessages.push({
      id: resultId,
      role: "tool",
      content: confirmation,
      toolCallId,
    });
    thread.messages.push({
      id: `am-${thread.id}-${thread.messages.length}`,
      author: "agent",
      text: replyText,
      userMessageId,
      timestamp: nextTimestamp(state),
    });
  });

  events.push(
    {
      type: "TEXT_MESSAGE_CHUNK",
      messageId: summaryId,
      role: "assistant",
      delta: COMMENT_SUMMARY_TEXT,
    },
    { type: "RUN_FINISHED", threadId: sessionId, runId },
  );

  if (toolCalls.length > 0) {
    state.messages.push({
      id: assistantToolsId,
      role: "assistant",
      content: "",
      toolCalls,
    });
    state.messages.push(...toolMessages);
  }
  state.messages.push({
    id: summaryId,
    role: "assistant",
    content: COMMENT_SUMMARY_TEXT,
  });

  return events;
}

/** Picks the sequence of AG-UI events of one turn from the prompt's text. */
function turnEvents(
  sessionId: string,
  prompt: string,
  runId: string,
  turn: number,
): Array<{ type: string; [key: string]: unknown }> {
  const started = { type: "RUN_STARTED", threadId: sessionId, runId };
  const finished = { type: "RUN_FINISHED", threadId: sessionId, runId };
  const text = (delta: string) => ({
    type: "TEXT_MESSAGE_CHUNK",
    messageId: `assistant-${turn}`,
    role: "assistant",
    delta,
  });
  const lower = prompt.toLowerCase();

  if (lower.includes("artifact")) {
    // The link the `publish_artifact` tool returns: Chatbot-relative, so the
    // anchor renders as a Next <Link> to the artifact route.
    const project = stateOf(sessionId).project;
    return [
      started,
      text(`See [Diagram](/agent/code/${project}/${sessionId}/artifacts/${ARTIFACT_NAME})`),
      finished,
    ];
  }

  if (lower.includes("list files")) {
    // The translator's sequence for two tool calls: the call's start/args/end
    // pair with a step around its result, inside one run.
    const events: Array<{ type: string; [key: string]: unknown }> = [started];
    for (const call of LIST_FILES_TOOL_CALLS) {
      events.push(
        {
          type: "TOOL_CALL_START",
          toolCallId: call.toolCallId,
          toolCallName: call.toolName,
        },
        { type: "TOOL_CALL_ARGS", toolCallId: call.toolCallId, delta: call.args },
        { type: "TOOL_CALL_END", toolCallId: call.toolCallId },
        {
          type: "STEP_STARTED",
          stepName: `tool:${call.toolName}:${call.toolCallId}`,
          rawEvent: { toolCallId: call.toolCallId },
        },
        {
          type: "TOOL_CALL_RESULT",
          messageId: `msg-tool-${turn}-${call.toolCallId}`,
          toolCallId: call.toolCallId,
          role: "tool",
          content: call.toolCallId === "tc-1" ? "README.md\nsrc/" : "# AI Chatbot",
        },
        {
          type: "STEP_FINISHED",
          stepName: `tool:${call.toolName}:${call.toolCallId}`,
          rawEvent: { toolCallId: call.toolCallId },
        },
      );
    }
    events.push(finished);
    return events;
  }

  if (lower.includes(LONG_TASK_MARKER)) return [started, text(LONG_TASK_TEXT), finished];

  return [started, text(HELLO_TEXT), finished];
}

/** Stamps one turn's events with the session's cursor and records their seq. */
function framesOf(
  state: SessionState,
  events: Array<{ type: string; [key: string]: unknown }>,
): WorkerStreamFrame[] {
  const frames = loggedFrames(events, {
    startSeq: state.seq + 1,
    epoch: state.epoch,
  });
  state.seq += frames.length;
  return frames;
}

// ---------------------------------------------------------------------------
// The responders
// ---------------------------------------------------------------------------

/**
 * Every RPC method the journeys reach. Anything a journey does not exercise
 * keeps the toolkit's healthy-worker default (`defaultWorkerResponders`), so a
 * missing entry surfaces as the default answer rather than as silence.
 */
export function e2eWorkerResponders(): Record<string, WorkerScenarioResponder> {
  return {
    initializeSession: (params) => {
      const state = stateOf(sessionIdOf(params));
      const project = paramsOf(params).project;
      if (typeof project === "string" && project.length > 0) state.project = project;
      return rpcResult({ sessionId: sessionIdOf(params) });
    },

    sendPrompt: (params): WorkerScenarioReply => {
      const sessionId = sessionIdOf(params);
      const state = stateOf(sessionId);
      const prompt = promptOf(params);
      const branchFromMessageId = paramsOf(params).branchFromMessageId;

      // Message Edit: the worker refuses to rewind a session it is still
      // running, before the stream exists (ADR 0015, ADR 0016 §2).
      if (typeof branchFromMessageId === "string" && state.running) {
        return rpcErrorReply(RpcErrorCode.QUEUE_CONFLICT, MESSAGE_EDIT_REJECTED);
      }

      const comments = outgoingCommentsOf(params);
      if (comments.length > 0) {
        for (const comment of comments) {
          if (
            "threadId" in comment &&
            !state.commentThreads.some(
              (thread) => thread.id === comment.threadId,
            )
          ) {
            return rpcErrorReply(
              RpcErrorCode.SESSION_NOT_FOUND,
              `Comment thread "${comment.threadId}" not found in the active session branch`,
            );
          }
        }
        state.turns += 1;
        const turn = state.turns;
        const events = commentTurnEvents(
          state,
          sessionId,
          prompt,
          comments,
          `run-${turn}`,
          turn,
        );
        const frames = framesOf(state, events);
        // Hold the result after the tool call so `Replying…` is visible.
        const resultIndex = events.findIndex(
          (event) => event.type === "TOOL_CALL_RESULT",
        );
        if (resultIndex >= 0) {
          frames[resultIndex] = {
            ...frames[resultIndex]!,
            delayMs: COMMENT_REPLY_DELAY_MS,
          };
        }
        return rpcStream(frames);
      }

      state.turns += 1;
      const turn = state.turns;
      const events = turnEvents(sessionId, prompt, `run-${turn}`, turn);
      const assistantText = events
        .filter((event) => event.type === "TEXT_MESSAGE_CHUNK")
        .map((event) => String(event.delta))
        .join("");

      state.messages.push(
        { id: `user-${turn}`, role: "user", content: prompt },
        { id: `assistant-${turn}`, role: "assistant", content: assistantText },
      );
      // A long task outlives its run stream: the worker keeps the turn, so the
      // client is idle while the worker is not.
      if (prompt.toLowerCase().includes(LONG_TASK_MARKER)) {
        state.running = true;
        state.restartPending = true;
      }

      return rpcStream(framesOf(state, events));
    },

    connectToSession: (params, request) => {
      const sessionId = sessionIdOf(params);
      const state = stateOf(sessionId);

      // The reconnect after a worker restart: the log's epoch is gone, so the
      // client's cursor belongs to a log that no longer exists. The answer is
      // the pre-stream 409 — never a truncated 200 body — and the restarted
      // worker has finished the interrupted turn (the snapshot below replays
      // its transcript under the new epoch).
      if (state.restartPending) {
        const interrupted = state.turns;
        state.restartPending = false;
        state.running = false;
        state.restarts += 1;
        state.epoch = `${EPOCH_PREFIX}-${state.restarts + 1}`;
        state.seq += 1;
        state.messages.push({
          id: `assistant-${interrupted}-recovered`,
          role: "assistant",
          content: RESTART_RECOVERY_TEXT,
        });
        return rpcErrorReply(RpcErrorCode.CURSOR_EPOCH_MISMATCH, CURSOR_EPOCH_MISMATCH);
      }

      const rpcParams = paramsOf(request.rpc?.params);
      const epoch = rpcParams.epoch;
      if (typeof epoch === "string" && epoch !== state.epoch) {
        return rpcErrorReply(RpcErrorCode.CURSOR_EPOCH_MISMATCH, CURSOR_EPOCH_MISMATCH);
      }

      const afterSeq = typeof rpcParams.afterSeq === "number" ? rpcParams.afterSeq : 0;
      return rpcStream(
        loggedFrames(
          [
            { type: "RUN_STARTED", threadId: sessionId, runId: `replay-${afterSeq}` },
            {
              type: "TEXT_MESSAGE_CHUNK",
              messageId: `assistant-${state.turns}-replay`,
              role: "assistant",
              delta: "replayed output",
            },
            { type: "RUN_FINISHED", threadId: sessionId, runId: `replay-${afterSeq}` },
          ],
          { startSeq: afterSeq, epoch: state.epoch },
        ),
      );
    },

    getSessionSnapshot: (params) => {
      const sessionId = sessionIdOf(params);
      const state = sessions.get(sessionId);
      // A session the worker never materialised has no cursor: the Chatbot
      // reads that as "brand new" and skips the skill/prompt lookups.
      if (!state) {
        return rpcResult({
          messages: [],
          cursor: null,
          running: false,
          pending: emptyPendingQueues(),
          turnFiles: {},
          commentThreads: [],
          activeTurnThreadIds: [],
        });
      }
      return rpcResult({
        messages: structuredClone(state.messages),
        cursor: { epoch: state.epoch, seq: state.seq },
        running: state.running,
        pending: emptyPendingQueues(),
        turnFiles: {},
        commentThreads: cloneThreads(state.commentThreads),
        // A scenario turn finishes inside its stream; persisted reloads are idle.
        activeTurnThreadIds: [],
      });
    },

    setCommentThreadResolved: (params) => {
      const p = paramsOf(params);
      const state = sessions.get(sessionIdOf(params));
      if (!state) {
        return rpcErrorReply(RpcErrorCode.SESSION_NOT_FOUND, "Session not found");
      }
      if (state.running) {
        return rpcErrorReply(
          RpcErrorCode.QUEUE_CONFLICT,
          COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE,
        );
      }
      const threadId = typeof p.threadId === "string" ? p.threadId : "";
      const resolved = typeof p.resolved === "boolean" ? p.resolved : false;
      const thread = state.commentThreads.find(
        (candidate) => candidate.id === threadId,
      );
      if (!thread) {
        return rpcErrorReply(
          RpcErrorCode.SESSION_NOT_FOUND,
          `Comment thread "${threadId}" not found in the active session branch`,
        );
      }
      thread.resolved = resolved;
      return rpcResult({ threadId, resolved });
    },

    getSessionStatus: (params) =>
      rpcResult({ running: sessions.get(sessionIdOf(params))?.running ?? false }),
  };
}
