import { authorizeSession, loadCodingAgentSessionSkills } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

export const GET = withAuth<{ sessionId: string }>(async (user, _req, ctx) => {
  const { sessionId } = await ctx.params;
  const access = await authorizeSession({ userId: user.id, sessionId });
  if (access.outcome !== "owner") {
    return Response.json({ skills: [] }, { status: 404 });
  }
  return Response.json(
    await loadCodingAgentSessionSkills({ userId: user.id, dbSession: access.session }),
  );
});
