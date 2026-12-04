import {
  loadCodingAgentSessionCapabilities,
} from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * The one recovery route for the session's metadata (model, thinking level,
 * skills, prompts): the client asks here only for what the server render
 * could not resolve, and the answer comes from the very same bridge readers
 * the render uses, so it cannot drift from the seeded data. Fields keep the
 * bootstrap's tri-state convention — `null` = the worker did not answer that
 * datum, an answer (even an empty list) is an answer.
 */
export const GET = withAuth<{ sessionId: string }>(async (user, _req, ctx) => {
  const { sessionId } = await ctx.params;
  const profile = await loadCodingAgentSessionCapabilities({
    userId: user.id,
    sessionId,
  });
  if (!profile) {
    return new Response("Session not found", { status: 404 });
  }
  return Response.json(profile);
});
