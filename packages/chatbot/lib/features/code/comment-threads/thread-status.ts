import type { CommentThread } from "coding-agent/protocol";

export type CommentThreadStatus =
  | "replying"
  | "no_reply"
  | "resolved"
  | "answered";

export type CommentThreadActivity = "resolved" | "replying" | "no-reply" | "idle";

export interface CommentThreadStatusContext {
  isRunning: boolean;
  activeTurnThreadIds?: readonly string[];
}

/**
 * The single source of truth for Comment Thread status across the transcript
 * cards, inline response threads and File Browser panel:
 *
 * - `resolved` wins over every active/waiting state (spec D1).
 * - `replying` requires a running Turn that includes the thread and no agent
 *   reply yet for the thread's latest user message.
 * - `no_reply` is an open thread whose latest message is from the user and is
 *   not waiting on an active Turn.
 * - `answered` is everything else (latest message from the agent).
 */
export function deriveCommentThreadStatus(
  thread: CommentThread,
  context: CommentThreadStatusContext,
): CommentThreadStatus {
  if (thread.resolved) return "resolved";
  const activeTurnThreadIds = context.activeTurnThreadIds ?? [];
  if (context.isRunning && activeTurnThreadIds.includes(thread.id)) {
    let lastUserMessageId: string | undefined;
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index];
      if (message?.author === "user") {
        lastUserMessageId = message.userMessageId;
        break;
      }
    }
    const alreadyReplied = lastUserMessageId
      ? thread.messages.some(
          (message) =>
            message.author === "agent" &&
            message.userMessageId === lastUserMessageId,
        )
      : thread.messages.some((message) => message.author === "agent");
    if (!alreadyReplied) return "replying";
  }
  const lastMessage = thread.messages[thread.messages.length - 1];
  if (lastMessage?.author === "user") return "no_reply";
  return "answered";
}

/**
 * Legacy File Browser activity vocabulary, derived from the canonical status
 * so `"no-reply"` and `"no_reply"` can never diverge.
 */
export function commentThreadActivity(
  thread: CommentThread,
  isRunning: boolean,
  activeTurnThreadIds: readonly string[],
): CommentThreadActivity {
  const status = deriveCommentThreadStatus(thread, {
    isRunning,
    activeTurnThreadIds,
  });
  switch (status) {
    case "resolved":
      return "resolved";
    case "replying":
      return "replying";
    case "no_reply":
      return "no-reply";
    default:
      return "idle";
  }
}
