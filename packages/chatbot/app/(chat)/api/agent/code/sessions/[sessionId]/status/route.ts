import { authorizeSession, openWorkerClient } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

export const GET = withAuth<{ sessionId: string }>(async (user, _req, ctx) => {
  const { sessionId } = await ctx.params;
  const access = await authorizeSession({ userId: user.id, sessionId });
  if (access.outcome !== "owner") {
    return Response.json({ running: false }, { status: 404 });
  }
  const client = openWorkerClient();
  const result = await client.getSessionStatus({ sessionId });
  return Response.json(result);
});
