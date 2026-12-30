import {
  ConflictError,
  InvalidParamsError,
  MAX_COMMENTS_PER_SEND,
  MAX_COMMENT_EXCERPT_LENGTH,
  MAX_COMMENT_EXCERPT_LINES,
  MAX_COMMENT_TEXT_LENGTH,
  SessionNotFoundError,
  validateOutgoingCommentsStructure,
  type CommentAnchor,
  type CommentInput,
  type CommentThread,
  type CommentThreadMessage,
  type OutgoingComment,
} from "../protocol";

export {
  MAX_COMMENTS_PER_SEND,
  MAX_COMMENT_EXCERPT_LENGTH,
  MAX_COMMENT_EXCERPT_LINES,
  MAX_COMMENT_TEXT_LENGTH,
};

export const COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE =
  "Cannot resolve a comment thread while the agent is running";

export const MAX_PREVIOUS_THREAD_MESSAGES = 6;
export const MAX_PREVIOUS_THREAD_CHARS = 4_000;

export interface PlannedComment {
  threadId: string;
  messageId: string;
  anchor: CommentAnchor;
  text: string;
  timestamp: number;
  isNewThread: boolean;
  isReply: boolean;
  anchorLabel: string;
  /** Existing thread messages shown as `<previous>` on replies. */
  previous: CommentThreadMessage[];
}

export interface CommentPlanningContext {
  existingThreads: readonly CommentThread[];
  assistantMessageIds: ReadonlySet<string>;
  assistantOrdinalByMessageId: ReadonlyMap<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function cloneAnchor(anchor: CommentAnchor): CommentAnchor {
  return anchor.kind === "file"
    ? {
        kind: "file",
        path: anchor.path,
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        excerpt: anchor.excerpt,
      }
    : {
        kind: "response",
        messageId: anchor.messageId,
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        excerpt: anchor.excerpt,
      };
}

export function cloneCommentMessage(
  message: CommentThreadMessage,
): CommentThreadMessage {
  return {
    id: message.id,
    author: message.author,
    text: message.text,
    userMessageId: message.userMessageId,
    timestamp: message.timestamp,
  };
}

/**
 * Defensive read of a persisted anchor. Returns `undefined` for anything that
 * does not describe a complete anchor so malformed JSONL entries are skipped.
 */
export function parseCommentAnchor(raw: unknown): CommentAnchor | undefined {
  if (!isRecord(raw)) return undefined;
  const startLine = raw.startLine;
  const endLine = raw.endLine;
  if (
    !isInteger(startLine) ||
    !isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    typeof raw.excerpt !== "string"
  ) {
    return undefined;
  }
  if (raw.kind === "file") {
    const path = nonEmptyString(raw.path);
    if (!path) return undefined;
    return { kind: "file", path, startLine, endLine, excerpt: raw.excerpt };
  }
  if (raw.kind === "response") {
    const messageId = nonEmptyString(raw.messageId);
    if (!messageId) return undefined;
    return {
      kind: "response",
      messageId,
      startLine,
      endLine,
      excerpt: raw.excerpt,
    };
  }
  return undefined;
}

/** Two anchors overlap when they target the same file/response and their line ranges intersect. */
export function commentAnchorsOverlap(
  a: CommentAnchor,
  b: CommentAnchor,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "file" && b.kind === "file" && a.path !== b.path) return false;
  if (
    a.kind === "response" &&
    b.kind === "response" &&
    a.messageId !== b.messageId
  ) {
    return false;
  }
  return a.startLine <= b.endLine && b.startLine <= a.endLine;
}

export function formatCommentLines(anchor: CommentAnchor): string {
  return anchor.startLine === anchor.endLine
    ? String(anchor.startLine)
    : `${anchor.startLine}-${anchor.endLine}`;
}

/** Human-readable anchor label used by the ReAct Cycle and tool details. */
export function formatCommentAnchorLabel(
  anchor: CommentAnchor,
  assistantOrdinalByMessageId?: ReadonlyMap<string, number>,
): string {
  if (anchor.kind === "file") {
    const lines = formatCommentLines(anchor);
    return `${anchor.path}:${lines}`;
  }
  const ordinal = assistantOrdinalByMessageId?.get(anchor.messageId) ?? 1;
  return `Response ${ordinal} · L${formatCommentLines(anchor)}`;
}

/**
 * Validate outgoing comments against the active (or surviving, for a Message
 * Edit) branch and mint every Worker-owned id. Throws typed RPC errors before
 * any mutation of the session or JSONL:
 *
 * - `InvalidParamsError` (400): limits, malformed shape, duplicate `threadId`,
 *   unsafe path, unknown assistant anchor;
 * - `SessionNotFoundError` (404): reply `threadId` not in the branch;
 * - `ConflictError` (409): overlapping open anchor.
 */
export function planComments(
  rawComments: readonly unknown[],
  context: CommentPlanningContext,
): PlannedComment[] {
  const validation = validateOutgoingCommentsStructure(rawComments);
  if (!validation.ok) {
    throw new InvalidParamsError(validation.error);
  }
  const comments = validation.comments ?? [];

  const planned: PlannedComment[] = [];
  const seenReplyThreadIds = new Set<string>();
  const newThreadAnchors: CommentAnchor[] = [];
  // Every reply reopens its target thread for the resulting branch state, so
  // a new anchor in the same request must not overlap any thread that will be
  // open after applying all replies (order-independent).
  const repliedThreadIds = new Set<string>();
  for (const comment of comments) {
    if ("threadId" in comment) repliedThreadIds.add(comment.threadId);
  }

  for (const comment of comments) {
    const text = comment.text;
    if ("threadId" in comment) {
      const threadId = comment.threadId;
      if (seenReplyThreadIds.has(threadId)) {
        throw new InvalidParamsError(
          `Duplicate comment threadId "${threadId}" in the same request`,
        );
      }
      seenReplyThreadIds.add(threadId);
      const thread = context.existingThreads.find(
        (candidate) => candidate.id === threadId,
      );
      if (!thread) {
        throw new SessionNotFoundError(
          `Comment thread "${threadId}" not found in the active session branch`,
        );
      }
      const anchor = cloneAnchor(thread.anchor);
      planned.push({
        threadId,
        messageId: crypto.randomUUID(),
        anchor,
        text,
        timestamp: Date.now(),
        isNewThread: false,
        isReply: true,
        anchorLabel: formatCommentAnchorLabel(
          anchor,
          context.assistantOrdinalByMessageId,
        ),
        previous: thread.messages.map(cloneCommentMessage),
      });
      continue;
    }

    const rawAnchor = comment.anchor;
    let anchor: CommentAnchor;
    if (rawAnchor.kind === "file") {
      anchor = cloneAnchor(rawAnchor);
    } else {
      if (!context.assistantMessageIds.has(rawAnchor.messageId)) {
        throw new InvalidParamsError(
          `Comment anchor messageId "${rawAnchor.messageId}" is not an assistant message in the active branch`,
        );
      }
      anchor = cloneAnchor(rawAnchor);
    }
    for (const thread of context.existingThreads) {
      if (thread.resolved && !repliedThreadIds.has(thread.id)) continue;
      if (commentAnchorsOverlap(thread.anchor, anchor)) {
        throw new ConflictError(
          "A comment thread is already open on an overlapping range",
        );
      }
    }
    if (
      newThreadAnchors.some((existing) =>
        commentAnchorsOverlap(existing, anchor),
      )
    ) {
      throw new ConflictError(
        "Two new comments in the same request have overlapping ranges",
      );
    }
    newThreadAnchors.push(anchor);
    planned.push({
      threadId: `t_${crypto.randomUUID()}`,
      messageId: crypto.randomUUID(),
      anchor,
      text,
      timestamp: Date.now(),
      isNewThread: true,
      isReply: false,
      anchorLabel: formatCommentAnchorLabel(
        anchor,
        context.assistantOrdinalByMessageId,
      ),
      previous: [],
    });
  }

  return planned;
}

export function commentInputsFromPlan(
  planned: readonly PlannedComment[],
): CommentInput[] {
  return planned.map((comment) => ({
    threadId: comment.threadId,
    messageId: comment.messageId,
    anchor: cloneAnchor(comment.anchor),
    text: comment.text,
    timestamp: comment.timestamp,
  }));
}

// ---------------------------------------------------------------------------
// Prompt XML composition and escaping (spec D3)
// ---------------------------------------------------------------------------

/**
 * Escape only the delimiters reserved by the comment wrapper and the attached
 * file fence. Generic `<`/`>` in code snippets (TSX, generics) are preserved
 * verbatim — converting everything to entities would corrupt code the model
 * must edit.
 */
export function escapeCommentContent(text: string): string {
  return text
    .replace(/<\/(comment|excerpt|previous|text)\s*>/gi, (_match, tag: string) => `<\\/${tag}>`)
    .replace(/<<<ATTACHED_FILE/g, () => "<<<\\ATTACHED_FILE")
    .replace(/<<<END_ATTACHED_FILE>>>/g, () => "<<<END_\\ATTACHED_FILE>>>");
}

function escapeCommentAttribute(value: string): string {
  return escapeCommentContent(value).replace(/"/g, "&quot;");
}

/**
 * Bound the `<previous>` block of a reply: at most the last 6 messages and
 * 4,000 characters, always preserving the first message that opened the
 * thread plus the most recent suffix, with an omission marker when truncated.
 */
export function formatPreviousThreadMessages(
  messages: readonly CommentThreadMessage[],
): string {
  if (messages.length === 0) return "";
  const MAX = MAX_PREVIOUS_THREAD_CHARS;
  const lineOfIndex = (index: number): string =>
    `[${messages[index]!.author}] ${escapeCommentContent(messages[index]!.text)}`;

  const clip = (line: string, maxLength: number): string => {
    if (line.length <= maxLength) return line;
    if (maxLength <= 0) return "";
    if (maxLength === 1) return "…";
    return `${line.slice(0, maxLength - 1)}…`;
  };

  const markerFor = (omitted: number): string =>
    omitted > 0 ? `[... ${omitted} earlier messages omitted ...]` : "";

  // ≤6 messages total: the thread's first message plus the contiguous tail.
  // The tail keeps the last 5 messages when over the window, never 7+.
  let candidateIndices: number[];
  if (messages.length <= MAX_PREVIOUS_THREAD_MESSAGES) {
    candidateIndices = Array.from({ length: messages.length }, (_, i) => i);
  } else {
    const tailStart = messages.length - (MAX_PREVIOUS_THREAD_MESSAGES - 1);
    candidateIndices = [
      0,
      ...Array.from(
        { length: MAX_PREVIOUS_THREAD_MESSAGES - 1 },
        (_, offset) => tailStart + offset,
      ),
    ];
  }

  const tailIndices = candidateIndices.slice(1);
  const rawFirstLine = lineOfIndex(0);
  if (tailIndices.length === 0) {
    return clip(rawFirstLine, MAX);
  }

  let firstLine = clip(rawFirstLine, MAX);
  let selectedStart = tailIndices.length; // index into tailIndices

  const totalFor = (start: number): number => {
    const omitted = tailIndices[start]! - 1;
    const marker = markerFor(omitted);
    let total = firstLine.length;
    if (marker) total += 1 + marker.length;
    for (let index = start; index < tailIndices.length; index += 1) {
      total += 1 + lineOfIndex(tailIndices[index]!).length;
    }
    return total;
  };

  // Walk backwards from the newest message; stop at the first one that does
  // not fit so the suffix stays contiguous (never skip a big middle message).
  for (let start = tailIndices.length - 1; start >= 0; start -= 1) {
    if (totalFor(start) <= MAX) {
      selectedStart = start;
    } else {
      break;
    }
  }

  if (selectedStart === tailIndices.length) {
    // Even the newest message alone (with the full first line) exceeds the
    // budget: keep the newest suffix but truncate oversized text segments.
    const newestIndex = tailIndices[tailIndices.length - 1]!;
    const omitted = newestIndex - 1;
    const marker = markerFor(omitted);
    const markerCost = marker ? 1 + marker.length : 0;
    const rawNewest = lineOfIndex(newestIndex);
    const newestBudget = Math.max(
      1,
      Math.min(rawNewest.length, Math.floor(MAX / 2)),
    );
    const maxFirstLen = Math.max(1, MAX - markerCost - 1 - 1 - newestBudget);
    if (firstLine.length > maxFirstLen) {
      firstLine = clip(firstLine, maxFirstLen);
    }
    const availableForNewest = MAX - firstLine.length - markerCost - 1;
    const newestLine = clip(rawNewest, availableForNewest);
    const lines = [firstLine];
    if (marker) lines.push(marker);
    lines.push(newestLine);
    return lines.join("\n");
  }

  const startOriginalIndex = tailIndices[selectedStart]!;
  const omitted = startOriginalIndex - 1;
  const marker = markerFor(omitted);
  const lines = [firstLine];
  if (marker) lines.push(marker);
  for (let index = selectedStart; index < tailIndices.length; index += 1) {
    lines.push(lineOfIndex(tailIndices[index]!));
  }
  return lines.join("\n");
}

export function composeCommentBlock(comment: PlannedComment): string {
  const { anchor } = comment;
  const attributes = [
    `thread="${escapeCommentAttribute(comment.threadId)}"`,
    `kind="${anchor.kind}"`,
  ];
  if (anchor.kind === "file") {
    attributes.push(`file="${escapeCommentAttribute(anchor.path)}"`);
  } else {
    attributes.push(`message="${escapeCommentAttribute(anchor.messageId)}"`);
  }
  attributes.push(`lines="${formatCommentLines(anchor)}"`);

  const lines = [
    `<comment ${attributes.join(" ")}>`,
    `<excerpt>${escapeCommentContent(anchor.excerpt)}</excerpt>`,
  ];
  if (comment.isReply) {
    lines.push("<previous>");
    lines.push(formatPreviousThreadMessages(comment.previous));
    lines.push("</previous>");
  }
  lines.push(`<text>${escapeCommentContent(comment.text)}</text>`);
  lines.push("</comment>");
  return lines.join("\n");
}

/** Append the comment XML section after any expanded/inlined prompt text. */
export function appendCommentBlocks(
  promptText: string,
  blocks: readonly string[],
): string {
  if (blocks.length === 0) return promptText;
  const section = blocks.join("\n\n");
  return promptText.trim().length > 0 ? `${promptText}\n\n${section}` : section;
}

/**
 * Remove the trailing comment XML blocks appended by `appendCommentBlocks`
 * before `splitAttachedFiles` scans persisted user text, so comment content is
 * never mistaken for an attached document.
 */
export function stripAppendedCommentBlocks(rawText: string): string {
  let text = rawText;
  while (text.endsWith("</comment>")) {
    // Find the opening tag of the trailing block at the start (comment-only
    // send) or at a line start, skipping any literal `<comment ` in content.
    let openIndex = -1;
    let searchEnd = text.length;
    while (searchEnd > 0) {
      const candidate = text.lastIndexOf("<comment ", searchEnd - 1);
      if (candidate === -1) break;
      if (candidate === 0 || text[candidate - 1] === "\n") {
        openIndex = candidate;
        break;
      }
      searchEnd = candidate;
    }
    if (openIndex === -1) break;
    let before = text.slice(0, openIndex);
    if (before === "") return "";
    // Strip the separator added by `appendCommentBlocks` (or any single
    // trailing newline left by a previous block).
    if (before.endsWith("\n\n")) before = before.slice(0, -2);
    else if (before.endsWith("\n")) before = before.slice(0, -1);
    text = before;
  }
  return text;
}

// ---------------------------------------------------------------------------
// Persisted comment-input projection (single-pass helpers)
// ---------------------------------------------------------------------------

function parseCommentInput(raw: unknown): CommentInput | undefined {
  if (!isRecord(raw)) return undefined;
  const threadId = nonEmptyString(raw.threadId);
  const messageId = nonEmptyString(raw.messageId);
  const anchor = parseCommentAnchor(raw.anchor);
  if (
    !threadId ||
    !messageId ||
    !anchor ||
    typeof raw.text !== "string" ||
    typeof raw.timestamp !== "number" ||
    !Number.isFinite(raw.timestamp)
  ) {
    return undefined;
  }
  return {
    threadId,
    messageId,
    anchor,
    text: raw.text,
    timestamp: raw.timestamp,
  };
}

export function parseCommentInputs(raw: unknown): CommentInput[] {
  if (!Array.isArray(raw)) return [];
  const inputs: CommentInput[] = [];
  for (const item of raw) {
    const parsed = parseCommentInput(item);
    if (parsed) inputs.push(parsed);
  }
  return inputs;
}

/**
 * Apply the normalized user inputs of one `user` message to the projected
 * thread list. Dedupes by message id so re-projection/replay is idempotent; a
 * user reply after a resolution reopens the thread.
 */
export function applyCommentInputs(
  threads: CommentThread[],
  inputs: readonly CommentInput[],
  userMessageId: string,
): void {
  for (const input of inputs) {
    let thread = threads.find((candidate) => candidate.id === input.threadId);
    if (!thread) {
      thread = {
        id: input.threadId,
        anchor: cloneAnchor(input.anchor),
        resolved: false,
        messages: [],
      };
      threads.push(thread);
    }
    if (thread.messages.some((message) => message.id === input.messageId)) {
      continue;
    }
    thread.messages.push({
      id: input.messageId,
      author: "user",
      text: input.text,
      userMessageId,
      timestamp: input.timestamp,
    });
    thread.resolved = false;
  }
}

export interface AgentCommentReply {
  threadId: string;
  text: string;
  userMessageId: string;
  messageId: string;
  timestamp: number;
}

/** Defensive read of `reply_to_comment` tool-result `details`. */
export function parseAgentCommentReply(
  details: unknown,
): AgentCommentReply | undefined {
  if (!isRecord(details)) return undefined;
  const threadId = nonEmptyString(details.threadId);
  const userMessageId = nonEmptyString(details.userMessageId);
  const messageId = nonEmptyString(details.messageId);
  if (
    !threadId ||
    !userMessageId ||
    !messageId ||
    typeof details.text !== "string" ||
    typeof details.timestamp !== "number" ||
    !Number.isFinite(details.timestamp)
  ) {
    return undefined;
  }
  return {
    threadId,
    text: details.text,
    userMessageId,
    messageId,
    timestamp: details.timestamp,
  };
}

export function applyAgentCommentReply(
  threads: CommentThread[],
  details: unknown,
): void {
  const reply = parseAgentCommentReply(details);
  if (!reply) return;
  const thread = threads.find((candidate) => candidate.id === reply.threadId);
  if (!thread) return;
  if (thread.messages.some((message) => message.id === reply.messageId)) return;
  thread.messages.push({
    id: reply.messageId,
    author: "agent",
    text: reply.text,
    userMessageId: reply.userMessageId,
    timestamp: reply.timestamp,
  });
}

export function applyCommentResolution(
  threads: CommentThread[],
  data: unknown,
): void {
  if (!isRecord(data)) return;
  const threadId = nonEmptyString(data.threadId);
  if (!threadId || typeof data.resolved !== "boolean") return;
  const thread = threads.find((candidate) => candidate.id === threadId);
  if (!thread) return;
  thread.resolved = data.resolved;
}

/**
 * Narrow a value received over RPC into the `OutgoingComment[]` contract,
 * rejecting anything that is not an array when present.
 */
export function assertOutgoingComments(value: unknown): OutgoingComment[] {
  const validation = validateOutgoingCommentsStructure(value);
  if (!validation.ok) {
    throw new InvalidParamsError(validation.error);
  }
  return validation.comments ?? [];
}
