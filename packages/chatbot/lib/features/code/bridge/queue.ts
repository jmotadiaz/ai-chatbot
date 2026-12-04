import "server-only";
import { openWorkerClient } from "./worker";
import {
  authorizeCodingAgentSession as authorizeSession,
} from "@/lib/features/code/session-auth";
import { workerErrorResponse } from "@/lib/features/code/worker-error-response";

/**
 * The four queue routes (`follow-up`, `steer`, `clear-queue`, `cancel`),
 * resolved by kind: request-shape validation, session authorization and
 * worker-error mapping in one place so the four routes cannot drift apart.
 *
 * Worker failures surface with the worker's own message and the matching
 * HTTP status — 409 for the single-pending/turn-state conflicts, 400 for
 * fail-fast validation, 404 for a missing session — never wrapped in a generic
 * line (US8/US18). The hook shows that message in the banner and the caller
 * keeps its draft.
 *
 * The status comes from the worker's typed error code through the seam's single
 * code→status table (ADR 0016), never from the message text: the wording of a
 * worker message can change without changing what the user sees. The mapping
 * itself lives in `workerErrorResponse`, shared with the streaming routes.
 */
export type QueueRouteKind = "follow-up" | "steer" | "clear-queue" | "cancel";

export async function handleQueuePost(
  req: Request,
  userId: string,
  kind: QueueRouteKind,
): Promise<Response> {
  const body = (await req.json()) as {
    sessionId?: unknown;
    text?: unknown;
  };
  if (typeof body.sessionId !== "string") {
    return new Response("sessionId is required", { status: 400 });
  }
  let text = "";
  if (kind === "follow-up" || kind === "steer") {
    if (typeof body.text !== "string" || body.text.trim().length === 0) {
      return new Response("sessionId and non-empty text are required", {
        status: 400,
      });
    }
    text = body.text;
  }
  const access = await authorizeSession({ userId, sessionId: body.sessionId });
  if (access.outcome !== "owner") {
    return new Response("Session not found", { status: 404 });
  }

  const client = openWorkerClient();
  const _traceRunId = crypto.randomUUID();
  try {
    switch (kind) {
      case "follow-up":
        return Response.json(
          await client.followUp({
            sessionId: body.sessionId,
            text,
            _traceRunId,
          }),
        );
      case "steer":
        return Response.json(
          await client.steer({ sessionId: body.sessionId, text, _traceRunId }),
        );
      case "clear-queue":
        return Response.json(
          await client.clearQueue({ sessionId: body.sessionId, _traceRunId }),
        );
      case "cancel":
        return Response.json(
          await client.cancelRun({ sessionId: body.sessionId, _traceRunId }),
        );
    }
  } catch (err) {
    return workerErrorResponse(err);
  }
}
