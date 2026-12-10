import { loadCodingAgentSnapshot } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * The worker owns both the rendered message snapshot and its resume cursor.
 * The BFF only authorizes access and supplies the persisted Pi-session link —
 * see `loadCodingAgentSnapshot`, which the session page's server render calls
 * too. This route remains the client's recovery path (cursor reset, missing
 * cursor) even when the initial snapshot arrived with the SSR payload.
 */
export const GET = withAuth<{ sessionId: string }>(async (user, req, ctx) => {
  const { sessionId } = await ctx.params;
  const parentSessionId =
    new URL(req.url).searchParams.get("parentSessionId") ?? undefined;

  const result = await loadCodingAgentSnapshot({
    userId: user.id,
    sessionId,
    parentSessionId,
  });

  if (!result.ok) {
    return new Response("Session not found", { status: 404 });
  }
  return Response.json(result.snapshot);
});
