import { openWorkerClient, authorizeCodingAgentSession } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

export const POST = withAuth<{ sessionId: string }>(async (user, req, ctx) => {
  const { sessionId } = await ctx.params;
  const access = await authorizeCodingAgentSession({ userId: user.id, sessionId });
  if (access.outcome !== "owner") {
    return Response.json({ error: "Session not found" }, { status: 404 });
  }

  const body = (await req.json()) as {
    promptName: string;
    values: Record<string, string>;
  };
  if (!body.promptName) {
    return Response.json({ error: "promptName is required" }, { status: 400 });
  }

  const client = openWorkerClient();
  await client.initializeSession({
    userId: user.id,
    sessionId,
    project: access.project,
  });

  try {
    const result = await client.resolvePrompt({
      sessionId,
      promptName: body.promptName,
      values: body.values ?? {},
    });
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
});
