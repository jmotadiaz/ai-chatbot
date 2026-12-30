import type { OutgoingComment } from "coding-agent/protocol";
import {
  isResponseComment,
  type PendingComment,
} from "./types";

export const MAX_OUTGOING_EXCERPT_CHARS = 4_000;
export const MAX_OUTGOING_EXCERPT_LINES = 120;

/**
 * Anchor excerpt for a pending draft, subject to the Bridge/Worker defensive
 * ceilings (spec D2). Both `CodeViewFrame` and `AgentResponse` already store
 * the full selected range in `lineText`; this only trims oversized drafts.
 */
export function excerptFromPendingComment(comment: PendingComment): string {
  let excerpt = comment.lineText ?? "";
  const lines = excerpt.split(/\r\n|\r|\n/);
  if (lines.length > MAX_OUTGOING_EXCERPT_LINES) {
    excerpt = lines.slice(0, MAX_OUTGOING_EXCERPT_LINES).join("\n");
  }
  if (excerpt.length > MAX_OUTGOING_EXCERPT_CHARS) {
    excerpt = excerpt.slice(0, MAX_OUTGOING_EXCERPT_CHARS);
  }
  return excerpt;
}

/**
 * Map local drafts to the structured comments sent alongside the prompt
 * (`forwardedProps.comments`, spec D2). Replies travel as `threadId`; new
 * comments carry their file/response anchor.
 */
export function toOutgoingComments(
  comments: readonly PendingComment[],
): OutgoingComment[] {
  return comments.map((comment): OutgoingComment => {
    if (comment.threadId) {
      return { threadId: comment.threadId, text: comment.text };
    }
    const excerpt = excerptFromPendingComment(comment);
    if (isResponseComment(comment)) {
      return {
        anchor: {
          kind: "response",
          messageId: comment.messageId,
          startLine: comment.startLine,
          endLine: comment.endLine,
          excerpt,
        },
        text: comment.text,
      };
    }
    return {
      anchor: {
        kind: "file",
        path: comment.file,
        startLine: comment.startLine,
        endLine: comment.endLine,
        excerpt,
      },
      text: comment.text,
    };
  });
}
