export interface LineRange {
  start: number; // 1-indexed, inclusive
  end: number; // 1-indexed, inclusive
}

interface PendingCommentBase {
  id: string;
  startLine: number;
  endLine: number; // 1-indexed, inclusive
  lineText: string; // Source snapshot for context
  text: string;
  createdAt: number;
  /**
   * When set, this draft is a reply to an existing Comment Thread instead of
   * a new pending comment. Absent on legacy localStorage drafts, which remain
   * valid new comments.
   */
  threadId?: string;
}

export interface FilePendingComment extends PendingCommentBase {
  /** Older stored comments have no kind and remain file comments. */
  kind?: "file";
  file: string; // POSIX relative path from project root
}

export interface ResponsePendingComment extends PendingCommentBase {
  kind: "response";
  messageId: string;
  turnNumber: number;
}

export type PendingComment = FilePendingComment | ResponsePendingComment;

export function isResponseComment(
  comment: PendingComment,
): comment is ResponsePendingComment {
  return comment.kind === "response";
}

/**
 * Two pending comments target the same anchor when their kind and identity
 * fields match. Response comments anchor to a message + range; file comments
 * anchor to a file + range. A legacy single-line file comment (`start=end`)
 * differs from a range anchored at its start line; callers that edit it into
 * a range preserve `existing.id` so `upsert` still replaces it by id.
 */
export function sameAnchor(a: PendingComment, b: PendingComment): boolean {
  if (isResponseComment(a) || isResponseComment(b)) {
    return (
      isResponseComment(a) &&
      isResponseComment(b) &&
      a.messageId === b.messageId &&
      a.startLine === b.startLine &&
      a.endLine === b.endLine
    );
  }
  return (
    a.file === b.file &&
    a.startLine === b.startLine &&
    a.endLine === b.endLine
  );
}

export const PENDING_COMMENTS_STORAGE_PREFIX = "coding-agent:comments:";

export function pendingCommentsStorageKey(sessionId: string): string {
  return `${PENDING_COMMENTS_STORAGE_PREFIX}${sessionId}`;
}
