import type { TranscriptProjection } from "./transcript-projector";
import {
  isResponseComment,
  type PendingComment,
  type ResponsePendingComment,
} from "./pending-comments/types";

/**
 * A response comment is orphaned when its message no longer renders as a
 * response block in the projected transcript.
 *
 * `editingMessageId` scopes the check to the surviving prefix (blocks before
 * the edited user message), since submitting a Message Edit discards the
 * abandoned branch. Replies (`threadId`) target an existing thread and are
 * validated branch-relative by the Worker instead of by message id here.
 */
export function findOrphanedResponseComment(
  projection: TranscriptProjection,
  comments: readonly PendingComment[],
  editingMessageId?: string | null,
): ResponsePendingComment | undefined {
  let blocks = projection.blocks;
  if (editingMessageId) {
    const editedBlockIndex = blocks.findIndex(
      (block) =>
        block.kind === "user" && block.message.id === editingMessageId,
    );
    if (editedBlockIndex >= 0) {
      blocks = blocks.slice(0, editedBlockIndex);
    }
  }
  const responseIds = new Set(
    blocks.flatMap((block) =>
      block.kind === "response" ? [block.message.id] : [],
    ),
  );
  return comments.find(
    (comment) =>
      isResponseComment(comment) &&
      !comment.threadId &&
      !responseIds.has(comment.messageId),
  ) as ResponsePendingComment | undefined;
}

/**
 * Turn number of the response message a response Comment Thread is anchored
 * to, derived from the projected transcript (falls back to 0 when unavailable).
 */
export function responseTurnNumberForMessage(
  projection: TranscriptProjection,
  messageId: string,
): number {
  let turnNumber = 0;
  for (const block of projection.blocks) {
    if (block.kind === "user") {
      turnNumber += 1;
      continue;
    }
    if (block.kind === "response" && block.message.id === messageId) {
      return block.commentTarget?.turnNumber ?? turnNumber;
    }
  }
  return 0;
}
