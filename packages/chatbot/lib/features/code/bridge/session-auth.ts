import "server-only";
import type { CodingAgentSession } from "@/lib/infrastructure/db/schema";
import { getSession } from "@/lib/features/code/session-store";

/**
 * The three ways a Coding Agent Session access request can resolve:
 *
 * - `owner`: the session has a DB row and the caller owns it. `project` comes
 *   from that row, and the row itself rides along (`session`) so callers never
 *   query `getSession` a second time for fields like the model fallback or the
 *   first-turn label.
 * - `subagent`: the session has no DB row (Subagent sub-sessions never get one,
 *   spec §4.4) and the `parentSessionId` the caller presented belongs to the
 *   caller. The parent's row decides the `project`; the client-supplied one is
 *   never trusted.
 * - `not-found`: anything else — no row, no (or an unowned) parent — fails
 *   closed.
 *
 * This is the one authorization decision for reaching a Coding Agent Session
 * (and, through it, its Subagents). Routes and actions stop consulting
 * `getSession` on their own: `/snapshot`, `/connect` and
 * `getSubagentSessionAction` all resolve through here, so ownership of a
 * Subagent's parent is checked in exactly one place.
 */
export type CodingAgentSessionAccess =
  | { outcome: "owner"; project: string; session: CodingAgentSession }
  | { outcome: "subagent"; project: string; parentSessionId: string }
  | { outcome: "not-found" };

export async function authorizeCodingAgentSession(input: {
  userId: string;
  sessionId: string;
  /** Subagent sub-sessions present this; the parent row decides both access and project. */
  parentSessionId?: string;
}): Promise<CodingAgentSessionAccess> {
  const session = await getSession({
    userId: input.userId,
    sessionId: input.sessionId,
  });
  if (session) {
    return { outcome: "owner", project: session.project, session };
  }

  if (!input.parentSessionId) return { outcome: "not-found" };
  const parent = await getSession({
    userId: input.userId,
    sessionId: input.parentSessionId,
  });
  if (!parent) return { outcome: "not-found" };
  return {
    outcome: "subagent",
    project: parent.project,
    parentSessionId: input.parentSessionId,
  };
}
