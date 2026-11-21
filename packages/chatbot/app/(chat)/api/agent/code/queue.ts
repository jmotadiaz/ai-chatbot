import { config } from "config";
import { WorkerClient } from "coding-agent/client";
import { getSession } from "@/lib/features/code/session-store";
import { workerErrorResponse } from "@/lib/features/code/worker-error-response";

/**
 * Shared plumbing for the queue routes (`follow-up`, `steer`,
 * `clear-queue`): session validation, session authorization and worker-error
 * mapping in one place so the three routes cannot drift apart.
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
export async function handleQueuePost(
  req: Request,
  userId: string,
  options: {
    /** `follow-up`/`steer` require text; `clear-queue` does not take any. */
    requireText: boolean;
    call: (
      client: WorkerClient,
      sessionId: string,
      text: string,
    ) => Promise<unknown>;
  },
): Promise<Response> {
  const body = (await req.json()) as {
    sessionId?: unknown;
    text?: unknown;
  };
  if (typeof body.sessionId !== "string") {
    return new Response("sessionId is required", { status: 400 });
  }
  let text = "";
  if (options.requireText) {
    if (
      typeof body.text !== "string" ||
      body.text.trim().length === 0
    ) {
      return new Response("sessionId and non-empty text are required", {
        status: 400,
      });
    }
    text = body.text;
  }
  const dbSession = await getSession({ userId, sessionId: body.sessionId });
  if (!dbSession) {
    return new Response("Session not found", { status: 404 });
  }
  const client = new WorkerClient(config.codingAgentWorkerUrl());
  try {
    const result = await options.call(client, body.sessionId, text);
    return Response.json(result);
  } catch (err) {
    return workerErrorResponse(err);
  }
}
