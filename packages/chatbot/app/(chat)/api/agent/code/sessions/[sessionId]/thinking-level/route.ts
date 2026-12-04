import { authorizeSession, loadCodingAgentSessionThinking } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * Read-only: the level is set by the run route, which receives it with the
 * prompt. This is only how the UI seeds its control with the level a session
 * already ran with; `thinking: null` means the worker has no session yet and
 * the UI keeps the catalog default for the selected model.
 */
export const GET = withAuth<{ sessionId: string }>(async (user, _req, ctx) => {
  const { sessionId } = await ctx.params;
  const access = await authorizeSession({ userId: user.id, sessionId });
  if (access.outcome !== "owner") {
    return Response.json({ thinking: null }, { status: 404 });
  }
  return Response.json(await loadCodingAgentSessionThinking(access.session));
});
