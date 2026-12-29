"use client";

import { usePendingComments } from "./pending-comments-provider";
import { CommentChip } from "@/components/code/file-browser/comment-chip";

export interface PendingCommentsBarProps {
  disabled?: boolean;
}

export const PendingCommentsBar: React.FC<PendingCommentsBarProps> = ({
  disabled = false,
}) => {
  const { comments, remove } = usePendingComments();
  if (comments.length === 0) return null;
  return (
    <div
      data-testid="pending-comments-bar"
      className="flex max-w-full items-center gap-1.5 overflow-x-auto px-3 pt-3 scrollbar-none"
    >
      {comments.map((comment) => (
        <CommentChip
          key={comment.id}
          comment={comment}
          onRemove={() => remove(comment.id)}
          disabled={disabled}
        />
      ))}
    </div>
  );
};
