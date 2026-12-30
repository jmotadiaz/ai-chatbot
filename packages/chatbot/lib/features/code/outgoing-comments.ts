import {
  MAX_COMMENTS_PER_SEND,
  MAX_COMMENT_EXCERPT_LENGTH,
  MAX_COMMENT_EXCERPT_LINES,
  MAX_COMMENT_TEXT_LENGTH,
  validateOutgoingCommentsStructure,
  type OutgoingComment,
  type OutgoingCommentsValidation,
} from "coding-agent/protocol";

export {
  MAX_COMMENTS_PER_SEND,
  MAX_COMMENT_EXCERPT_LENGTH,
  MAX_COMMENT_EXCERPT_LINES,
  MAX_COMMENT_TEXT_LENGTH,
};

export type OutgoingCommentsParseResult = OutgoingCommentsValidation;

/**
 * Bridge-side validation of `forwardedProps.comments` (spec D2).
 *
 * Delegates the structural checks and limits to the shared protocol validator
 * so the Bridge and the Worker can never drift. The Worker remains the
 * authority for branch-dependent rules (thread existence, duplicate threadIds,
 * overlapping open anchors and response message ids). Rejecting invalid shapes
 * here means a malformed request never reaches `initializeSession` or
 * `sendPrompt`.
 */
export function parseOutgoingComments(
  raw: unknown,
): OutgoingCommentsParseResult {
  const result = validateOutgoingCommentsStructure(raw);
  if (!result.ok) {
    return {
      ok: false,
      error: `forwardedProps.${result.error}`,
    };
  }
  return { ok: true, comments: result.comments as OutgoingComment[] | undefined };
}
