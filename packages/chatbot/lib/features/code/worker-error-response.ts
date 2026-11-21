import { workerErrorDetails } from "coding-agent/client";
import { rpcErrorHttpStatus } from "coding-agent/protocol";

/**
 * JSON error response for a worker failure; the body is `{ error: message }`.
 *
 * The status comes from the typed JSON-RPC code through the seam's single
 * code→status table (ADR 0016) — never from the message text, whose wording
 * can change without changing what the user sees. A failure without a code
 * (a non-worker error, or an older worker build) maps to the generic 500.
 *
 * The worker's own message is always kept verbatim (US8/US18): the composer
 * banner shows it as-is, never a generic status line.
 */
export function workerErrorResponse(err: unknown): Response {
  const { code, message } = workerErrorDetails(err);
  return Response.json(
    { error: message || "Worker request failed" },
    { status: code === undefined ? 500 : rpcErrorHttpStatus(code) },
  );
}
