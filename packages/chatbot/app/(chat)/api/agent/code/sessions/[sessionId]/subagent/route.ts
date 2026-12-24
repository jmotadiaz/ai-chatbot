import { openWorkerClient, authorizeCodingAgentSession } from "@/lib/features/code/bridge";
import { workerErrorResponse } from "@/lib/features/code/worker-error-response";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * Resolve a Subagent tool call to its child session. The route's `sessionId`
 * is the parent session: authorization is the Bridge's ownership decision on
 * that parent (same fail-closed pattern as `/snapshot` and `/connect`), so an
 * unowned or missing parent answers 404 before any worker call. A worker
 * lookup failure (no child session for the tool call) keeps the worker's own
 * status and message so the link renders nothing.
 */
export const GET = withAuth<{ sessionId: string }>(async (user, req, ctx) => {
  const { sessionId } = await ctx.params;
  const toolCallId = new URL(req.url).searchParams.get("toolCallId");
  if (!toolCallId) {
    return new Response("toolCallId is required", { status: 400 });
  }

  const access = await authorizeCodingAgentSession({
    userId: user.id,
    sessionId,
  });
  if (access.outcome !== "owner") {
    return new Response("Session not found", { status: 404 });
  }

  const client = openWorkerClient();
  try {
    const result = await client.getSubagentSession({
      parentSessionId: sessionId,
      toolCallId,
    });
    return Response.json({ subSessionId: result.subSessionId });
  } catch (err) {
    return workerErrorResponse(err);
  }
});
