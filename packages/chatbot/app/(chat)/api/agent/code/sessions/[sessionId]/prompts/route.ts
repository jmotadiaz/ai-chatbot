import { authorizeSession, loadCodingAgentSessionPrompts } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

export const GET = withAuth<{ sessionId: string }>(async (user, _req, ctx) => {
  const { sessionId } = await ctx.params;
  const access = await authorizeSession({ userId: user.id, sessionId });
  if (access.outcome !== "owner") {
    return Response.json({ prompts: [], sessions: [] }, { status: 404 });
  }
  try {
    return Response.json(
      await loadCodingAgentSessionPrompts({ userId: user.id, dbSession: access.session }),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
});
