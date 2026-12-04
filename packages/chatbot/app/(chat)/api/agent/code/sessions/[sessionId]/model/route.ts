import { authorizeSession, loadCodingAgentSessionModel } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * The worker (Pi session) is the authority on which model a session uses.
 * The DB modelId is only the model the session was created with, used as a
 * fallback when the worker has no session material yet. The reconciliation
 * against the Gateway catalog lives in `loadCodingAgentSessionModel`, shared
 * with the session page's server render.
 */
export const GET = withAuth<{ sessionId: string }>(async (user, _req, ctx) => {
  const { sessionId } = await ctx.params;
  const access = await authorizeSession({ userId: user.id, sessionId });
  if (access.outcome !== "owner") {
    return new Response("Session not found", { status: 404 });
  }
  return Response.json(await loadCodingAgentSessionModel(access.session));
});
