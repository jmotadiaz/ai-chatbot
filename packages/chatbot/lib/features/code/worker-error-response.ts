import { workerErrorDetails } from "coding-agent/client";

/**
 * HTTP mapping of a worker failure for the BFF routes, in one place so the
 * streaming routes and the queue routes cannot drift apart.
 *
 * The status is derived from the JSON-RPC code when there is one (409 = the
 * single-pending queue conflict) and from the worker's message otherwise: the
 * worker still collapses most pre-stream rejections to `-32603`, so prose is
 * the only discriminator for "Session not found" and for the fail-fast
 * validations. Ticket 04 types those codes on the worker side and this
 * function loses its string tests.
 *
 * The worker's own message is always kept verbatim (US8/US18): the composer
 * banner shows it as-is, never a generic status line.
 */
export function workerErrorStatus(
  code: number | undefined,
  message: string,
): number {
  if (code === 409 || /already pending|no turn is running/i.test(message)) {
    return 409;
  }
  if (/Session not found/.test(message)) {
    return 404;
  }
  if (
    /required|non-empty|plain text|cannot be queued|does not accept/i.test(
      message,
    )
  ) {
    return 400;
  }
  return 500;
}

/** JSON error response for a worker failure; the body is `{ error: message }`. */
export function workerErrorResponse(err: unknown): Response {
  const { code, message } = workerErrorDetails(err);
  return Response.json(
    { error: message || "Worker request failed" },
    { status: workerErrorStatus(code, message) },
  );
}
