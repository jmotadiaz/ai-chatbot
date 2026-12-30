import {
  ConflictError,
  InvalidParamsError,
  SessionNotFoundError,
  isSafeRelativePath,
  type CommentAnchor,
  type CommentInput,
  type CommentThread,
  type CommentThreadMessage,
} from "../protocol";
import type { OutgoingComment } from "../protocol";

export const COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE =
  "Cannot resolve a comment thread while the agent is running";

export const MAX_COMMENTS_PER_SEND = 25;
export const MAX_COMMENT_TEXT_LENGTH = 8_000;
export const MAX_COMMENT_EXCERPT_LENGTH = 4_000;
export const MAX_COMMENT_EXCERPT_LINES = 120;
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

function excerptLineCount(excerpt: string): number {
  return excerpt.split(/\r\n|\r|\n/).length;
}

function validateExcerpt(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new InvalidParamsError("Comment excerpt must be a string");
  }
  if (raw.length > MAX_COMMENT_EXCERPT_LENGTH) {
    throw new InvalidParamsError(
      `Comment excerpt must be at most ${MAX_COMMENT_EXCERPT_LENGTH} characters`,
    );
  }
  if (excerptLineCount(raw) > MAX_COMMENT_EXCERPT_LINES) {
    throw new InvalidParamsError(
      `Comment excerpt must be at most ${MAX_COMMENT_EXCERPT_LINES} lines`,
    );
  }
  return raw;
}

function validateAnchorForNewThread(
  raw: unknown,
  context: CommentPlanningContext,
): CommentAnchor {
  if (!isRecord(raw)) {
    throw new InvalidParamsError("Comment anchor must be an object");
  }
  if (raw.kind !== "file" && raw.kind !== "response") {
    throw new InvalidParamsError("Comment anchor kind must be 'file' or 'response'");
  }
  const startLine = raw.startLine;
  const endLine = raw.endLine;
  if (
    !isInteger(startLine) ||
    !isInteger(endLine) ||
    startLine < 1 ||
    startLine > endLine
  ) {
    throw new InvalidParamsError(
      "Comment anchor requires integers 1 <= startLine <= endLine",
    );
  }
  const excerpt = validateExcerpt(raw.excerpt);
  if (raw.kind === "file") {
    const path = raw.path;
    if (typeof path !== "string" || !isSafeRelativePath(path)) {
      throw new InvalidParamsError(
        "Comment anchor path must be a safe project-relative path",
      );
    }
    return { kind: "file", path, startLine, endLine, excerpt };
  }
  const messageId = raw.messageId;
  if (typeof messageId !== "string" || messageId.length === 0) {
    throw new InvalidParamsError(
      "Response comment anchor requires an assistant messageId",
    );
  }
  if (!context.assistantMessageIds.has(messageId)) {
    throw new InvalidParamsError(
      `Comment anchor messageId "${messageId}" is not an assistant message in the active branch`,
    );
  }
  return { kind: "response", messageId, startLine, endLine, excerpt };
}

function validateCommentText(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new InvalidParamsError("Comment text must be a non-empty string");
  }
  if (raw.length > MAX_COMMENT_TEXT_LENGTH) {
    throw new InvalidParamsError(
      `Comment text must be at most ${MAX_COMMENT_TEXT_LENGTH} characters`,
    );
  }
  return raw;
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
  if (rawComments.length > MAX_COMMENTS_PER_SEND) {
    throw new InvalidParamsError(
      `At most ${MAX_COMMENTS_PER_SEND} comments are allowed per request`,
    );
  }

  const planned: PlannedComment[] = [];
  const seenReplyThreadIds = new Set<string>();
  const newThreadAnchors: CommentAnchor[] = [];

  for (const raw of rawComments) {
    if (!isRecord(raw)) {
      throw new InvalidParamsError("Comment must be an object");
    }
    const text = validateCommentText(raw.text);
    const hasThreadId = raw.threadId !== undefined;
    const hasAnchor = raw.anchor !== undefined;
    if (hasThreadId === hasAnchor) {
      throw new InvalidParamsError(
        "Comment must provide either threadId (reply) or anchor (new thread)",
      );
    }

    if (hasThreadId) {
      const threadId = nonEmptyString(raw.threadId);
      if (!threadId) {
        throw new InvalidParamsError("Comment threadId must be a non-empty string");
      }
      if (seenReplyThreadIds.has(threadId)) {
        throw new InvalidParamsError(
          `Duplicate comment threadId "${threadId}" in the same request`,
        );
      }
      seenReplyThreadIds.add(threadId);
      const thread = context.existingThreads.find((candidate) => candidate.id === threadId);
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

    const anchor = validateAnchorForNewThread(raw.anchor, context);
    for (const thread of context.existingThreads) {
      if (thread.resolved) continue;
      if (commentAnchorsOverlap(thread.anchor, anchor)) {
        throw new ConflictError(
          "A comment thread is already open on an overlapping range",
        );
      }
    }
    if (newThreadAnchors.some((existing) => commentAnchorsOverlap(existing, anchor))) {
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
  const lineOf = (message: CommentThreadMessage) =>
    `[${message.author}] ${escapeCommentContent(message.text)}`;

  let firstLine = lineOf(messages[0]!);
  if (firstLine.length > MAX_PREVIOUS_THREAD_CHARS) {
    firstLine = `${firstLine.slice(0, MAX_PREVIOUS_THREAD_CHARS - 1)}…`;
  }

  const recentStart = Math.max(1, messages.length - MAX_PREVIOUS_THREAD_MESSAGES);
  let used = firstLine.length;
  const chosenRecent: number[] = [];
  for (let index = messages.length - 1; index >= recentStart; index -= 1) {
    const line = lineOf(messages[index]!);
    if (used + 1 + line.length <= MAX_PREVIOUS_THREAD_CHARS) {
      chosenRecent.unshift(index);
      used += 1 + line.length;
    }
  }

  let omitted = messages.length - 1 - chosenRecent.length;
  let marker = omitted > 0 ? `[... ${omitted} earlier messages omitted ...]` : "";
  while (
    chosenRecent.length > 0 &&
    used + 1 + marker.length > MAX_PREVIOUS_THREAD_CHARS
  ) {
    const dropped = chosenRecent.shift()!;
    used -= 1 + lineOf(messages[dropped]!).length;
    omitted += 1;
    marker = `[... ${omitted} earlier messages omitted ...]`;
  }

  let firstOut = firstLine;
  if (marker && used + 1 + marker.length > MAX_PREVIOUS_THREAD_CHARS) {
    const available = MAX_PREVIOUS_THREAD_CHARS - 1 - marker.length;
    if (available > 1 && firstOut.length > available) {
      firstOut = `${firstOut.slice(0, available - 1)}…`;
    }
  }

  const lines = [firstOut];
  if (marker) lines.push(marker);
  for (const index of chosenRecent) {
    lines.push(lineOf(messages[index]!));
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
    const markerIndex = text.lastIndexOf("\n\n<comment ");
    if (markerIndex === -1) break;
    text = text.slice(0, markerIndex);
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
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new InvalidParamsError("sendPrompt comments must be an array");
  }
  return value as OutgoingComment[];
}
