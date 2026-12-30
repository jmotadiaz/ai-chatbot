import {
  openWorkerClient,
  authorizeCodingAgentSession,
} from "@/lib/features/code/bridge";
import { workerErrorResponse } from "@/lib/features/code/worker-error-response";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * Resolve or reopen a Comment Thread on a Coding Agent Session's active branch
 * (spec D6). Authorization goes through the Bridge's single guardian; the
 * Worker owns the thread lookup and the turn-state guard, and its typed
 * 404/409 statuses travel back verbatim through `workerErrorResponse`.
 */
export const POST = withAuth<{ sessionId: string; threadId: string }>(
  async (user, req, ctx) => {
    const { sessionId, threadId } = await ctx.params;
    const access = await authorizeCodingAgentSession({
      userId: user.id,
      sessionId,
    });
    if (access.outcome !== "owner") {
      return new Response("Session not found", { status: 404 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "resolved must be a boolean" }, { status: 400 });
    }
    const resolved = (body as { resolved?: unknown } | null)?.resolved;
    if (typeof resolved !== "boolean") {
      return Response.json({ error: "resolved must be a boolean" }, { status: 400 });
    }

    const client = openWorkerClient();
    try {
      const result = await client.setCommentThreadResolved({
        sessionId,
        project: access.project,
        threadId,
        resolved,
      });
      return Response.json(result);
    } catch (err) {
      return workerErrorResponse(err);
    }
  },
);
