import type { Message } from "@ag-ui/client";
import type {
  CommentAnchor,
  CommentThread,
  CommentThreadMessage,
} from "coding-agent/protocol";
import { describeToolCall } from "./tool-summary";
import { safeStringify } from "./json";
import {
  assistantOriginId,
  type ReActCycle,
  type ReActCycleStep,
} from "./react-cycles";
import type { ToolCallGroup } from "./types";
import type { TurnChangedFile, TurnFilesMap } from "./turn-files";
import {
  deriveCommentThreadStatus,
  type CommentThreadStatus,
} from "./comment-threads/thread-status";

export type { CommentThreadStatus };

export interface CommentThreadCard {
  readonly thread: CommentThread;
  readonly userMessageId: string;
  /** Messages of this thread exchanged in the Turn that owns `userMessageId`. */
  readonly exchange: readonly CommentThreadMessage[];
}

export interface ProjectTranscriptArgs {
  messages: readonly Message[];
  toolErrors?: ReadonlyMap<string, true>;
  toolTimings?: ReadonlyMap<string, { startedAt: number; finishedAt?: number }>;
  turnFiles?: TurnFilesMap;
  commentThreads?: readonly CommentThread[];
  activeTurnThreadIds?: readonly string[];
  /**
   * Turn (initial user message id) that owns each thread's latest user
   * comment, keyed by thread id. Prevents live tool calls from earlier turns
   * being re-projected into a newer turn.
   */
  commentTurnUserMessageIdByThreadId?: Readonly<Record<string, string>>;
  isRunning: boolean;
  project?: string;
  enableResponseComments?: boolean;
}

export type TranscriptBlock =
  | { kind: "user"; id: string; message: Message }
  | { kind: "cycle"; id: string; cycle: ReActCycle }
  | {
      kind: "response";
      id: string;
      message: Message;
      commentTarget?: { turnNumber: number };
    };

export interface TranscriptProjection {
  readonly blocks: readonly TranscriptBlock[];
  /** Changed files resolved to the block that hosts their card. */
  readonly turnFilesByBlockId: ReadonlyMap<string, readonly TurnChangedFile[]>;
  /** Persisted threads merged with live `reply_to_comment` replies. */
  readonly commentThreads: readonly CommentThread[];
  /** Thread ids included in the currently running Turn (empty when idle). */
  readonly activeTurnThreadIds: readonly string[];
  readonly commentThreadStatus: (thread: CommentThread) => CommentThreadStatus;
  /** One card per thread per Turn that commented on it, keyed by user message id. */
  readonly commentCardsByUserMessageId: ReadonlyMap<
    string,
    readonly CommentThreadCard[]
  >;
}

const EMPTY_COMMENT_THREADS: readonly CommentThread[] = Object.freeze([]);
const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const EMPTY_COMMENT_CARDS: ReadonlyMap<string, readonly CommentThreadCard[]> =
  new Map();

export const EMPTY_TRANSCRIPT_PROJECTION: TranscriptProjection = {
  blocks: [],
  turnFilesByBlockId: new Map(),
  commentThreads: EMPTY_COMMENT_THREADS,
  activeTurnThreadIds: EMPTY_STRING_ARRAY,
  commentThreadStatus: () => "answered",
  commentCardsByUserMessageId: EMPTY_COMMENT_CARDS,
};

export interface AbandonedBranch {
  /** Index of the edited user block, or -1 when not editing a present message. */
  editedBlockIndex: number;
  /** First block of the dimmed suffix (blocks.length when nothing is abandoned). */
  abandonedStartIndex: number;
  /** True for every block in the abandoned suffix, including cycles. */
  isAbandoned: (blockIndex: number) => boolean;
  /** Visible message blocks (user + response) after the edited one. */
  discardedMessageCount: number;
}

function tryParse(s: string): unknown | undefined {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function stringContent(content: unknown): string {
  if (typeof content === "string") return content;
  return safeStringify(content ?? "");
}

function extractArgs(tc: { function?: { arguments?: string }; args?: unknown }): {
  raw: string;
  parsed: unknown;
} {
  const argString =
    typeof tc.function?.arguments === "string" ? tc.function.arguments : "";
  if (argString) {
    const parsed = tryParse(argString);
    return { raw: argString, parsed: parsed ?? argString };
  }
  if (tc.args !== undefined) {
    return { raw: safeStringify(tc.args), parsed: tc.args };
  }
  return { raw: "", parsed: undefined };
}

function contentText(message: Message): string {
  return typeof message.content === "string" ? message.content : "";
}

function formatAnchorLines(anchor: CommentAnchor): string {
  return anchor.startLine === anchor.endLine
    ? String(anchor.startLine)
    : `${anchor.startLine}-${anchor.endLine}`;
}

function formatAnchorLabel(
  anchor: CommentAnchor,
  turnNumberByMessageId: ReadonlyMap<string, number>,
): string {
  const lines = formatAnchorLines(anchor);
  if (anchor.kind === "file") {
    const base = anchor.path.split("/").pop() || anchor.path;
    return `${base}:${lines}`;
  }
  const ordinal = turnNumberByMessageId.get(anchor.messageId) ?? 1;
  return `Response ${ordinal} · L${lines}`;
}

function replyMessageIdFromResult(group: ToolCallGroup): string | undefined {
  if (!group.result) return undefined;
  try {
    const parsed: unknown = JSON.parse(group.result);
    if (parsed && typeof parsed === "object") {
      const record = parsed as { details?: unknown; messageId?: unknown };
      const details = (record.details ?? parsed) as {
        messageId?: unknown;
      };
      if (typeof details.messageId === "string" && details.messageId) {
        return details.messageId;
      }
    }
  } catch {
    // Plain-text tool result (the normal live AG-UI shape).
  }
  return undefined;
}

/**
 * Project AG-UI Messages into the transcript the Coding Agent UI renders in a
 * single pass: tool pairing, ReAct Cycles, response comment eligibility and
 * turn-files anchoring all resolve here, with no React or DOM dependency.
 */
export function projectTranscript(
  args: ProjectTranscriptArgs,
): TranscriptProjection {
  const {
    messages,
    toolErrors,
    toolTimings,
    turnFiles,
    commentThreads = EMPTY_COMMENT_THREADS,
    activeTurnThreadIds,
    commentTurnUserMessageIdByThreadId,
    isRunning,
    project,
    enableResponseComments = true,
  } = args;

  const threadsById = new Map<string, CommentThread>();
  for (const thread of commentThreads) threadsById.set(thread.id, thread);
  const snapshotToolErrorIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== "tool") continue;
    if ((message as Message & { isError?: unknown }).isError !== true) continue;
    const toolCallId = (message as Message & { toolCallId?: unknown }).toolCallId;
    if (typeof toolCallId === "string" && toolCallId.length > 0) {
      snapshotToolErrorIds.add(toolCallId);
    }
  }
  const hasToolError = (toolCallId: string): boolean =>
    toolErrors?.has(toolCallId) === true ||
    snapshotToolErrorIds.has(toolCallId);
  const turnNumberByMessageId = new Map<string, number>();
  {
    let preTurnNumber = 0;
    for (const message of messages) {
      if (message.role === "user") preTurnNumber += 1;
      else if (message.role === "assistant" && preTurnNumber > 0) {
        turnNumberByMessageId.set(message.id, preTurnNumber);
      }
    }
  }
  const anchorLabelForToolCall = (toolName: string, parsed: unknown) => {
    if (toolName !== "reply_to_comment") return undefined;
    if (!parsed || typeof parsed !== "object") return undefined;
    const threadId = (parsed as { threadId?: unknown }).threadId;
    if (typeof threadId !== "string") return undefined;
    const thread = threadsById.get(threadId);
    if (!thread) return undefined;
    return formatAnchorLabel(thread.anchor, turnNumberByMessageId);
  };

  const blocks: TranscriptBlock[] = [];
  const lastBlockIdByAnchor = new Map<string, string>();
  const toolGroupsById = new Map<string, ToolCallGroup>();
  let cycle: ReActCycle | null = null;
  let turnNumber = 0;
  const toolCallMessageIndexById = new Map<string, number>();
  const userMessageIndexById = new Map<string, number>();
  let candidateResponse: Extract<TranscriptBlock, { kind: "response" }> | null =
    null;

  const pushBlock = (block: TranscriptBlock) => {
    blocks.push(block);
    const anchorId =
      block.kind === "cycle" ? block.cycle.originMessageId : block.message.id;
    // Later blocks carrying the same Message own the turn-files card.
    lastBlockIdByAnchor.set(anchorId, block.id);
  };

  const flushCycle = () => {
    if (cycle && cycle.steps.length > 0) {
      pushBlock({ kind: "cycle", id: cycle.id, cycle });
    }
    cycle = null;
  };

  const appendStep = (originMessageId: string, step: ReActCycleStep) => {
    if (!cycle) {
      // Keyed by the step that opens the cycle: an assistant Message can open
      // two of them (its reasoning, then the tools it emitted with its text),
      // so the Message id alone would collide.
      const key = step.kind === "reasoning" ? `r:${step.id}` : `t:${step.id}`;
      cycle = { id: `cycle:${key}`, originMessageId, steps: [] };
    }
    cycle.originMessageId = originMessageId;
    cycle.steps.push(step);
  };

  const finishTurn = () => {
    if (candidateResponse && enableResponseComments) {
      candidateResponse.commentTarget = { turnNumber };
    }
    candidateResponse = null;
  };

  for (const [messageIndex, message] of messages.entries()) {
    if (message.role === "assistant") {
      const toolGroups: ToolCallGroup[] = (message.toolCalls ?? []).map(
        (tc) => {
          const { raw, parsed } = extractArgs(tc);
          const timing = toolTimings?.get(tc.id);
          const startedAt = timing?.startedAt;
          const finishedAt = timing?.finishedAt;
          const toolName = (tc.function?.name ?? tc.type ?? "tool") as string;
          toolCallMessageIndexById.set(tc.id, messageIndex);
          const anchorLabel = anchorLabelForToolCall(toolName, parsed);
          const desc = describeToolCall(toolName, parsed, {
            project,
            rawArgs: raw,
            ...(anchorLabel ? { anchorLabel } : {}),
          });
          const group: ToolCallGroup = {
            id: tc.id,
            name: toolName,
            args: raw,
            argsParsed: parsed,
            status: finishedAt
              ? hasToolError(tc.id)
                ? "error"
                : "ok"
              : "running",
            startedAt,
            finishedAt,
            summary: desc.summary,
            summaryTitle: desc.title,
          };
          toolGroupsById.set(group.id, group);
          return group;
        },
      );

      if (contentText(message).trim().length > 0) {
        // The assistant addressed the user: the cycle is over before this text.
        flushCycle();
        const response: Extract<TranscriptBlock, { kind: "response" }> = {
          kind: "response",
          id: message.id,
          message,
        };
        pushBlock(response);
        if (turnNumber > 0) candidateResponse = response;
      }
      for (const group of toolGroups) {
        appendStep(message.id, { kind: "tool", id: group.id, group });
      }
      continue;
    }

    if (message.role === "tool") {
      const id = (message as Message & { toolCallId?: string }).toolCallId;
      const group = id ? toolGroupsById.get(id) : undefined;
      if (id && group) {
        group.result = stringContent(message.content);
        group.status = hasToolError(id) ? "error" : "ok";
        const timing = toolTimings?.get(id);
        group.finishedAt = timing?.finishedAt;
        const anchorLabel = anchorLabelForToolCall(
          group.name,
          group.argsParsed,
        );
        const desc = describeToolCall(group.name, group.argsParsed, {
          project,
          rawArgs: group.args,
          result: group.result,
          status: group.status,
          ...(anchorLabel ? { anchorLabel } : {}),
        });
        group.summary = desc.summary;
        group.summaryTitle = desc.title;
      }
      // Orphan tool messages are dropped silently.
      continue;
    }

    if (message.role === "user") {
      finishTurn();
      turnNumber += 1;
      userMessageIndexById.set(message.id, messageIndex);
      flushCycle();
      pushBlock({ kind: "user", id: message.id, message });
      continue;
    }

    if (message.role === "reasoning") {
      if (contentText(message).trim().length === 0) continue;
      appendStep(assistantOriginId(message.id), {
        kind: "reasoning",
        id: message.id,
        message,
      });
      continue;
    }
  }

  flushCycle();
  if (!isRunning) finishTurn();

  const turnFilesByBlockId = new Map<string, readonly TurnChangedFile[]>();
  if (turnFiles && turnFiles.size > 0) {
    for (const [messageId, files] of turnFiles) {
      const blockId = lastBlockIdByAnchor.get(messageId);
      if (blockId) turnFilesByBlockId.set(blockId, files);
    }
  }

  // --- Live `reply_to_comment` replies (spec D5) ---
  // Only successful, completed calls with a tool result project into threads;
  // rejected calls (`STEP_FINISHED.isError` / snapshot `isError` -> tool errors)
  // never render. A call projects only into the Turn that owns the thread's
  // latest user comment: an older Turn's tool call keeps its place before the
  // newer user message and is never re-stamped with a newer userMessageId.
  const activeTurnIdsForReplies = new Set(activeTurnThreadIds ?? []);
  const liveRepliesByThreadId = new Map<string, CommentThreadMessage[]>();
  for (const group of toolGroupsById.values()) {
    if (group.name !== "reply_to_comment") continue;
    if (group.result === undefined) continue;
    if (group.status !== "ok") continue;
    if (hasToolError(group.id)) continue;
    const parsed = group.argsParsed;
    if (!parsed || typeof parsed !== "object") continue;
    const record = parsed as { threadId?: unknown; text?: unknown };
    if (typeof record.threadId !== "string" || record.threadId.length === 0) {
      continue;
    }
    if (typeof record.text !== "string" || record.text.trim().length === 0) {
      continue;
    }
    const thread = threadsById.get(record.threadId);
    if (!thread) continue;
    let threadLastUserMessageId: string | undefined;
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index];
      if (message?.author === "user") {
        threadLastUserMessageId = message.userMessageId;
        break;
      }
    }
    const turnUserId =
      commentTurnUserMessageIdByThreadId?.[thread.id] ?? threadLastUserMessageId;
    if (!turnUserId) continue;
    let userMessageIndex = userMessageIndexById.get(turnUserId);
    if (
      userMessageIndex === undefined &&
      isRunning &&
      activeTurnIdsForReplies.has(thread.id)
    ) {
      // Optimistic user ids are replaced by the worker UUID on
      // MESSAGES_SNAPSHOT; if the tool result raced ahead of that binding,
      // fall back to the latest user message in the transcript.
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]?.role === "user") {
          userMessageIndex = index;
          break;
        }
      }
    }
    if (userMessageIndex === undefined) continue;
    const callIndex = toolCallMessageIndexById.get(group.id);
    if (callIndex === undefined || callIndex <= userMessageIndex) continue;
    const userMessageId = turnUserId;
    const reply: CommentThreadMessage = {
      id: replyMessageIdFromResult(group) ?? `reply-${group.id}`,
      author: "agent",
      text: record.text,
      userMessageId,
      timestamp: group.finishedAt ?? group.startedAt ?? 0,
    };
    const matchesExisting = (message: CommentThreadMessage) =>
      message.id === reply.id ||
      (message.author === "agent" &&
        message.text === reply.text &&
        (message.userMessageId === reply.userMessageId ||
          message.userMessageId === undefined));
    if (thread.messages.some(matchesExisting)) continue;
    const live = liveRepliesByThreadId.get(thread.id) ?? [];
    if (live.some(matchesExisting)) continue;
    live.push(reply);
    liveRepliesByThreadId.set(thread.id, live);
  }

  let effectiveCommentThreads = commentThreads;
  if (liveRepliesByThreadId.size > 0) {
    effectiveCommentThreads = commentThreads.map((thread) => {
      const replies = liveRepliesByThreadId.get(thread.id);
      if (!replies || replies.length === 0) return thread;
      return { ...thread, messages: [...thread.messages, ...replies] };
    });
  }

  const effectiveActiveTurnThreadIds =
    activeTurnThreadIds ?? EMPTY_STRING_ARRAY;
  const statusContext = {
    isRunning,
    activeTurnThreadIds: effectiveActiveTurnThreadIds,
  };
  const statusById = new Map<string, CommentThreadStatus>();
  for (const thread of effectiveCommentThreads) {
    statusById.set(thread.id, deriveCommentThreadStatus(thread, statusContext));
  }
  const commentThreadStatus = (thread: CommentThread): CommentThreadStatus =>
    statusById.get(thread.id) ??
    deriveCommentThreadStatus(thread, statusContext);

  const cardLists = new Map<string, CommentThreadCard[]>();
  for (const thread of effectiveCommentThreads) {
    const seenUserMessageIds = new Set<string>();
    for (const message of thread.messages) {
      if (message.author !== "user") continue;
      if (!message.userMessageId) continue;
      if (seenUserMessageIds.has(message.userMessageId)) continue;
      seenUserMessageIds.add(message.userMessageId);
      const exchange = thread.messages.filter(
        (candidate) => candidate.userMessageId === message.userMessageId,
      );
      const list = cardLists.get(message.userMessageId) ?? [];
      list.push({ thread, userMessageId: message.userMessageId, exchange });
      cardLists.set(message.userMessageId, list);
    }
  }
  const commentCardsByUserMessageId: ReadonlyMap<
    string,
    readonly CommentThreadCard[]
  > =
    cardLists.size > 0
      ? new Map(
          [...cardLists.entries()].map(([key, list]) => [
            key,
            Object.freeze([...list]),
          ]),
        )
      : EMPTY_COMMENT_CARDS;

  return {
    blocks,
    turnFilesByBlockId,
    commentThreads: effectiveCommentThreads,
    activeTurnThreadIds: effectiveActiveTurnThreadIds,
    commentThreadStatus,
    commentCardsByUserMessageId,
  };
}

/**
 * Shared Abandoned Branch selection for Message Edit. Every block after the
 * edited user block is dimmed (cycles included); the discarded message count
 * that drives the banner counts only visible user/response message blocks.
 */
export function selectAbandonedBranch(
  projection: TranscriptProjection,
  editingMessageId: string | null | undefined,
): AbandonedBranch {
  const notEditing = (): AbandonedBranch => ({
    editedBlockIndex: -1,
    abandonedStartIndex: projection.blocks.length,
    isAbandoned: () => false,
    discardedMessageCount: 0,
  });
  if (!editingMessageId) return notEditing();

  const editedBlockIndex = projection.blocks.findIndex(
    (block) =>
      block.kind === "user" && block.message.id === editingMessageId,
  );
  if (editedBlockIndex < 0) return notEditing();

  const abandonedStartIndex = editedBlockIndex + 1;
  let discardedMessageCount = 0;
  for (let index = abandonedStartIndex; index < projection.blocks.length; index++) {
    const kind = projection.blocks[index]!.kind;
    if (kind === "user" || kind === "response") discardedMessageCount += 1;
  }

  return {
    editedBlockIndex,
    abandonedStartIndex,
    isAbandoned: (blockIndex) => blockIndex >= abandonedStartIndex,
    discardedMessageCount,
  };
}
