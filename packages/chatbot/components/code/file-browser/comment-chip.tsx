"use client";

import { MessageSquare, X } from "lucide-react";
import {
  isResponseComment,
  type PendingComment,
} from "@/lib/features/code/pending-comments/types";

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

function label(comment: PendingComment): string {
  if (isResponseComment(comment)) {
    const range =
      comment.startLine === comment.endLine
        ? `L${comment.startLine}`
        : `L${comment.startLine}–${comment.endLine}`;
    return `Response ${comment.turnNumber} · ${range}`;
  }
  return `${basename(comment.file)}:${comment.startLine}`;
}

function removeLabel(comment: PendingComment): string {
  if (isResponseComment(comment)) {
    return `Remove comment on Response ${comment.turnNumber} line ${comment.startLine}`;
  }
  return `Remove comment on ${comment.file} line ${comment.startLine}`;
}

export interface CommentChipProps {
  comment: PendingComment;
  onRemove: () => void;
  /** Mid-turn lock: comments do not travel in the queue. */
  disabled?: boolean;
}

export const CommentChip: React.FC<CommentChipProps> = ({
  comment,
  onRemove,
  disabled = false,
}) => (
  <div className="flex h-7 max-w-72 shrink-0 items-center gap-1.5 rounded-lg bg-secondary-accent pr-1 pl-2 text-[13px]">
    <MessageSquare
      size={13}
      aria-hidden="true"
      className="shrink-0 text-blue-700 dark:text-blue-300"
    />
    <span className="shrink-0 font-mono text-xs">{label(comment)}</span>
    <span className="min-w-0 truncate text-muted-foreground" title={comment.text}>
      {comment.text}
    </span>
    <button
      type="button"
      aria-label={removeLabel(comment)}
      onClick={onRemove}
      disabled={disabled}
      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-border hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
    >
      <X size={13} />
    </button>
  </div>
);
