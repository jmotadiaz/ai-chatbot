import type { TranscriptProjection } from "./transcript-projector";
import {
  isResponseComment,
  type PendingComment,
  type ResponsePendingComment,
} from "@/components/code/file-browser/types";

/**
 * A response comment is orphaned when its message no longer renders as a
 * response block in the projected transcript.
 */
export function findOrphanedResponseComment(
  projection: TranscriptProjection,
  comments: readonly PendingComment[],
): ResponsePendingComment | undefined {
  const responseIds = new Set(
    projection.blocks.flatMap((block) =>
      block.kind === "response" ? [block.message.id] : [],
    ),
  );
  return comments.find(
    (comment) =>
      isResponseComment(comment) && !responseIds.has(comment.messageId),
  ) as ResponsePendingComment | undefined;
}
