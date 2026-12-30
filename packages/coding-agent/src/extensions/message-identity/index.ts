import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  getSessionMessageIdentity,
  readMessageId,
  stampClientPromptText,
  stampCommentInputs,
  stampMessageId,
  type SessionMessageIdentity,
} from "../../session/message-identity";

/** Name of the named inline extension that stamps immutable message identities. */
export const MESSAGE_IDENTITY_EXTENSION_NAME = "message-identity";

function stampPendingUser<T extends object>(
  target: T,
  identity: SessionMessageIdentity,
): T & { messageId: string } {
  const pending = identity.consumePendingPromptUser();
  const id = pending?.id ?? crypto.randomUUID();
  const stamped = stampMessageId(target, id);
  if (pending?.clientPromptText !== undefined) {
    stampClientPromptText(stamped, pending.clientPromptText);
  }
  if (pending?.commentInputs !== undefined) {
    stampCommentInputs(stamped, pending.commentInputs);
  }
  return stamped;
}

/**
 * First-party extension: immutable message identity stamping.
 *
 * Registered unconditionally by `makeCreateRuntime` so parent sessions, disk
 * reloads, Subagents, and standalone `SessionRegistry` tests all stamp
 * persistent `messageId`s in Pi's `message_start` and `message_end` extension
 * hooks — which run before `session.subscribe` listeners and before
 * `sessionManager.appendMessage()`.
 */
export default function registerMessageIdentityExtension(pi: ExtensionAPI): void {
  pi.on("message_start", (event, ctx) => {
    const identity = getSessionMessageIdentity(ctx.sessionManager);
    if (!identity) return;

    const message = event.message;
    if (!message || typeof message !== "object") return;

    if (message.role === "user") {
      if (readMessageId(message)) return;
      stampPendingUser(message, identity);
      return;
    }

    if (message.role === "assistant") {
      const id = identity.startAssistant();
      stampMessageId(message, id);
    }
  });

  pi.on("message_end", (event, ctx) => {
    const identity = getSessionMessageIdentity(ctx.sessionManager);
    if (!identity) return;

    const message = event.message;
    if (!message || typeof message !== "object") return;

    if (message.role === "user") {
      // Idempotent fallback: never overwrite a `messageId` already stamped in
      // `message_start`.
      if (readMessageId(message)) return;
      return { message: stampPendingUser({ ...message }, identity) };
    }

    if (message.role === "assistant") {
      const id =
        identity.takeActiveAssistantId() ??
        readMessageId(message) ??
        crypto.randomUUID();
      return { message: stampMessageId({ ...message }, id) };
    }

    if (message.role === "toolResult") {
      const toolCallId =
        "toolCallId" in message && typeof message.toolCallId === "string"
          ? message.toolCallId
          : undefined;
      const id =
        (toolCallId ? identity.takeToolResultId(toolCallId) : null) ??
        readMessageId(message) ??
        crypto.randomUUID();
      return { message: stampMessageId({ ...message }, id) };
    }
  });
}
