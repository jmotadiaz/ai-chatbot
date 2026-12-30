"use client";

import * as React from "react";
import type { CommentThreadStatus } from "@/lib/features/code/comment-threads/thread-status";
import { cn } from "@/lib/utils/helpers";

function statusLabel(status: CommentThreadStatus): string | null {
  switch (status) {
    case "replying":
      return "Replying…";
    case "no_reply":
      return "No reply";
    case "resolved":
      return "Resolved";
    default:
      return null;
  }
}

export interface ThreadStatusBadgeProps {
  status: CommentThreadStatus;
  /** Stable test hook; defaults to the cards' `thread-status`. */
  testId?: string;
}

/**
 * Shared status pill for Comment Thread cards and inline response threads so
 * "Replying…" (role=status), "No reply" and "Resolved" render identically.
 */
export const ThreadStatusBadge: React.FC<ThreadStatusBadgeProps> = ({
  status,
  testId,
}) => {
  const label = statusLabel(status);
  if (!label) return null;
  const tone =
    status === "no_reply"
      ? "border-amber-500/40 text-amber-700 dark:text-amber-300"
      : status === "replying"
        ? "border-blue-500/40 text-blue-700 dark:text-blue-300"
        : "border-border text-muted-foreground";
  return (
    <span
      data-testid={testId}
      data-status={status}
      role={status === "replying" ? "status" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-medium",
        tone,
      )}
    >
      {label}
    </span>
  );
};
