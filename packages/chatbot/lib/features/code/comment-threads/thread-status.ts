import type { CommentThread } from "coding-agent/protocol";

export type CommentThreadActivity = "resolved" | "replying" | "no-reply" | "idle";

/**
 * Derive the visible activity of a Comment Thread in the File Browser from
 * the snapshot's `running` + `activeTurnThreadIds`:
 *
 * - `resolved` never shows `Replying…` or `No reply` (spec D1).
 * - `replying` requires the Turn to be running, the thread to be part of the
 *   active Turn, and its latest message to still be the user's (no reply yet).
 * - `no-reply` is an open thread whose latest message is from the user and is
 *   not waiting on an active Turn.
 */
export function commentThreadActivity(
  thread: CommentThread,
  isRunning: boolean,
  activeTurnThreadIds: readonly string[],
): CommentThreadActivity {
  if (thread.resolved) return "resolved";
  const lastMessage = thread.messages[thread.messages.length - 1];
  const waitingForReply = lastMessage?.author === "user";
  if (isRunning && activeTurnThreadIds.includes(thread.id) && waitingForReply) {
    return "replying";
  }
  if (waitingForReply) return "no-reply";
  return "idle";
}
