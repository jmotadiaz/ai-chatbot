import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Name of the named inline extension that registers `reply_to_comment`. */
export const COMMENT_THREADS_EXTENSION_NAME = "comment-threads";

export const REPLY_TO_COMMENT_TOOL_NAME = "reply_to_comment";

export interface ActiveTurnCommentSeed {
  threadId: string;
  anchorLabel: string;
}

/**
 * Per-Turn comment threading state, bound 1:1 to a `SessionManager` through a
 * private WeakMap (same pattern as `SessionMessageIdentity`, ADR 0017/ADR
 * 0019): zero process-global mutable state.
 */
export interface ActiveTurnComments {
  /** PK of the initial user message of this Turn. */
  userMessageId: string;
  /** Thread ids awaiting/participating in this Turn (insertion order). */
  pendingByThreadId: Set<string>;
  anchorLabelByThreadId: Map<string, string>;
  answeredByThreadId: Set<string>;
}

export function createActiveTurnComments(
  userMessageId: string,
  comments: readonly ActiveTurnCommentSeed[],
): ActiveTurnComments {
  const pendingByThreadId = new Set<string>();
  const anchorLabelByThreadId = new Map<string, string>();
  for (const comment of comments) {
    pendingByThreadId.add(comment.threadId);
    anchorLabelByThreadId.set(comment.threadId, comment.anchorLabel);
  }
  return {
    userMessageId,
    pendingByThreadId,
    anchorLabelByThreadId,
    answeredByThreadId: new Set<string>(),
  };
}

const activeTurnComments = new WeakMap<object, ActiveTurnComments>();

export function getActiveTurnComments(
  sessionManager: object | null | undefined,
): ActiveTurnComments | undefined {
  if (!sessionManager || typeof sessionManager !== "object") return undefined;
  return activeTurnComments.get(sessionManager);
}

export function setActiveTurnComments(
  sessionManager: object | null | undefined,
  active: ActiveTurnComments,
): void {
  if (!sessionManager || typeof sessionManager !== "object") return;
  activeTurnComments.set(sessionManager, active);
}

export function clearActiveTurnComments(
  sessionManager: object | null | undefined,
): void {
  if (!sessionManager || typeof sessionManager !== "object") return;
  activeTurnComments.delete(sessionManager);
}

const ReplyToCommentParams = Type.Object({
  threadId: Type.String({
    description: "Id of the comment thread this reply belongs to",
  }),
  text: Type.String({
    description:
      "Markdown reply for the comment thread; keep it focused on that comment",
  }),
});

interface ReplyToCommentDetails {
  threadId: string;
  text: string;
  userMessageId: string;
  anchorLabel: string;
  messageId: string;
  timestamp: number;
}

function rejectedReply(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text" as const, text }],
    details,
    isError: true,
  };
}

function buildCommentThreadsInstructions(active: ActiveTurnComments): string {
  const lines = [
    "## Comment Threads",
    "The user sent comments on specific file lines or assistant response blocks. For each comment thread below, apply any requested code change first, then call reply_to_comment({ threadId, text }) once to answer inside that thread. Do not repeat the thread answers in the chat response; keep the chat response to a brief summary.",
  ];
  for (const threadId of active.pendingByThreadId) {
    const anchorLabel = active.anchorLabelByThreadId.get(threadId) ?? threadId;
    lines.push(`- thread ${threadId}: ${anchorLabel}`);
  }
  return lines.join("\n");
}

/**
 * First-party `reply_to_comment` tool and prompt instructions. Replies are
 * persisted as `toolResult.details` and projected into Comment Threads on the
 * active branch; rejected calls (`isError: true`) never create a reply.
 */
export default function registerCommentThreadsExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: REPLY_TO_COMMENT_TOOL_NAME,
    label: "Reply to comment",
    description:
      "Reply inside a user comment thread of the current Turn. Call it once per thread after applying any requested code changes; rejected calls (unknown/duplicate thread or empty text) do not record a reply.",
    parameters: ReplyToCommentParams,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const active = getActiveTurnComments(ctx.sessionManager);
      if (!active || active.pendingByThreadId.size === 0) {
        return rejectedReply(
          "There are no active comment threads awaiting a reply in this turn.",
        );
      }
      const threadId = typeof params.threadId === "string" ? params.threadId : "";
      if (!active.pendingByThreadId.has(threadId)) {
        return rejectedReply(
          `Comment thread "${threadId}" is not part of the active turn.`,
          { threadId },
        );
      }
      if (active.answeredByThreadId.has(threadId)) {
        return rejectedReply(
          `Comment thread "${threadId}" has already been answered in this turn.`,
          { threadId },
        );
      }
      const text = typeof params.text === "string" ? params.text : "";
      if (text.trim().length === 0) {
        return rejectedReply(
          "reply_to_comment text must be a non-empty string.",
          { threadId },
        );
      }

      active.answeredByThreadId.add(threadId);
      const messageId = crypto.randomUUID();
      const timestamp = Date.now();
      const anchorLabel =
        active.anchorLabelByThreadId.get(threadId) ?? threadId;
      const details: ReplyToCommentDetails = {
        threadId,
        text,
        userMessageId: active.userMessageId,
        anchorLabel,
        messageId,
        timestamp,
      };
      return {
        content: [
          {
            type: "text" as const,
            text: `Reply recorded for comment thread ${threadId} (${anchorLabel}).`,
          },
        ],
        details,
      };
    },
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const active = getActiveTurnComments(ctx.sessionManager);
    if (!active || active.pendingByThreadId.size === 0) return;
    const instructions = buildCommentThreadsInstructions(active);
    const basePrompt = event.systemPrompt ?? "";
    return {
      systemPrompt: basePrompt
        ? `${basePrompt}\n\n${instructions}`
        : instructions,
    };
  });
}
