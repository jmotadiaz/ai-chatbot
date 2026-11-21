import { workerErrorDetails } from "coding-agent/client";
import { rpcErrorHttpStatus } from "coding-agent/protocol";

/**
 * The Chatbot's single worker-failure → HTTP response mapping, shared by the
 * streaming routes (`code/route.ts`, `code/connect/route.ts`) and the queue
 * routes (`code/queue.ts`), so the code→status table and the body format exist
 * once instead of once per route family.
 *
 * **The status** comes from the typed JSON-RPC code through the seam's single
 * code→status table (ADR 0016) — never from the message text, whose wording can
 * change without changing what the user sees. A failure without a code (a
 * non-worker error, or an older worker build) maps to the generic 500.
 *
 * **The body is the worker's own message, verbatim, as plain text.** Both
 * consumers show that text to the user as-is: the queue client reads
 * `response.text()` straight into the composer banner, and the run/connect
 * streams go through `@ag-ui/client`, which turns a non-2xx into
 * `HTTP <status>: <body>` and JSON-stringifies a JSON body — an `{error}`
 * envelope therefore reached the banner as `HTTP 409: {"error":"…"}`. Plain text
 * is also what the queue routes already answered (US8/US18) and what these two
 * routes already use for their own domain failures (`Session not found`,
 * `Session project mismatch`, `Cursor reset required`); their `application/json`
 * bodies are reserved for request-shape validation, which a worker failure is
 * not. One helper means one format to keep verbatim.
 */
export function workerErrorResponse(err: unknown): Response {
  const { code, message } = workerErrorDetails(err);
  return new Response(message || "Worker request failed", {
    status: code === undefined ? 500 : rpcErrorHttpStatus(code),
  });
}
