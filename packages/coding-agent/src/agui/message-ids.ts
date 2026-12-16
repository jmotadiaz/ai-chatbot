/**
 * Reasoning sub-block id projection for assistant messages.
 *
 * Persisted message primary keys (`user`, `assistant`, `toolResult`) are owned
 * by `src/session/message-identity.ts` and read verbatim from the Pi session.
 * A reasoning ("thinking") block is not a separate row in the session log; it
 * is projected 1:1 from its owning assistant message's immutable PK so live
 * streaming and transcript reload always agree without any deduper.
 */

/** Id for the reasoning ("thinking") block attached to an assistant message. */
export function reasoningMessageId(assistantId: string): string {
  return `${assistantId}-reason`;
}
