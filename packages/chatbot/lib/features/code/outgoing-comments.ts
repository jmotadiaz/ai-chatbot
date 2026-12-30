import {
  isSafeRelativePath,
  type OutgoingComment,
} from "coding-agent/protocol";

/**
 * Bridge-side validation of `forwardedProps.comments` (spec D2).
 *
 * Mirrors the Worker's structural checks and limits (the Worker remains the
 * authority for branch-dependent rules: thread existence, duplicate threadIds,
 * overlapping open anchors and response message ids). Rejecting invalid shapes
 * here means a malformed request never reaches `initializeSession` or
 * `sendPrompt`.
 */
export const MAX_COMMENTS_PER_SEND = 25;
export const MAX_COMMENT_TEXT_LENGTH = 8_000;
export const MAX_COMMENT_EXCERPT_LENGTH = 4_000;
export const MAX_COMMENT_EXCERPT_LINES = 120;

export type OutgoingCommentsParseResult =
  | { ok: true; comments: OutgoingComment[] | undefined }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function validateAnchor(anchor: unknown, index: number): string | null {
  if (!isRecord(anchor)) {
    return `comments[${index}].anchor must be an object`;
  }
  if (anchor.kind !== "file" && anchor.kind !== "response") {
    return `comments[${index}].anchor.kind must be 'file' or 'response'`;
  }
  const startLine = anchor.startLine;
  const endLine = anchor.endLine;
  if (
    !isInteger(startLine) ||
    !isInteger(endLine) ||
    startLine < 1 ||
    startLine > endLine
  ) {
    return `comments[${index}].anchor requires integers 1 <= startLine <= endLine`;
  }
  const excerpt = anchor.excerpt;
  if (typeof excerpt !== "string") {
    return `comments[${index}].anchor.excerpt must be a string`;
  }
  if (excerpt.length > MAX_COMMENT_EXCERPT_LENGTH) {
    return `comments[${index}].anchor.excerpt must be at most ${MAX_COMMENT_EXCERPT_LENGTH} characters`;
  }
  if (excerpt.split(/\r\n|\r|\n/).length > MAX_COMMENT_EXCERPT_LINES) {
    return `comments[${index}].anchor.excerpt must be at most ${MAX_COMMENT_EXCERPT_LINES} lines`;
  }
  if (anchor.kind === "file") {
    if (typeof anchor.path !== "string" || !isSafeRelativePath(anchor.path)) {
      return `comments[${index}].anchor.path must be a safe project-relative path`;
    }
    return null;
  }
  if (typeof anchor.messageId !== "string" || anchor.messageId.length === 0) {
    return `comments[${index}].anchor.messageId must be a non-empty string`;
  }
  return null;
}

function validateComment(raw: unknown, index: number): string | null {
  if (!isRecord(raw)) {
    return `comments[${index}] must be an object`;
  }
  const text = raw.text;
  if (typeof text !== "string" || text.trim().length === 0) {
    return `comments[${index}].text must be a non-empty string`;
  }
  if (text.length > MAX_COMMENT_TEXT_LENGTH) {
    return `comments[${index}].text must be at most ${MAX_COMMENT_TEXT_LENGTH} characters`;
  }
  const hasThreadId = raw.threadId !== undefined;
  const hasAnchor = raw.anchor !== undefined;
  if (hasThreadId === hasAnchor) {
    return `comments[${index}] must provide either threadId or anchor`;
  }
  if (hasThreadId) {
    if (typeof raw.threadId !== "string" || raw.threadId.length === 0) {
      return `comments[${index}].threadId must be a non-empty string`;
    }
    return null;
  }
  return validateAnchor(raw.anchor, index);
}

export function parseOutgoingComments(raw: unknown): OutgoingCommentsParseResult {
  if (raw === undefined) return { ok: true, comments: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, error: "forwardedProps.comments must be an array" };
  }
  if (raw.length > MAX_COMMENTS_PER_SEND) {
    return {
      ok: false,
      error: `forwardedProps.comments must contain at most ${MAX_COMMENTS_PER_SEND} comments`,
    };
  }
  for (let index = 0; index < raw.length; index += 1) {
    const error = validateComment(raw[index], index);
    if (error) return { ok: false, error };
  }
  return { ok: true, comments: raw as OutgoingComment[] };
}
