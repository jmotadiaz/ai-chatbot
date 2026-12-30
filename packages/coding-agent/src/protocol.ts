/**
 * The Bridge↔Worker wire protocol (ADR 0016).
 *
 * One module owns the JSON-RPC envelope, the payload shapes both halves of the
 * seam exchange, and the error codes they agree on. The two halves live in this
 * package — the `/rpc` handler (`src/transports/http.ts`) and the official
 * client (`src/client/worker-client.ts`) — and the Chatbot's BFF imports the
 * same declarations through the `coding-agent/protocol` subpath instead of
 * keeping hand-maintained mirrors.
 *
 * The module is deliberately **isomorphic and dependency-free**: no `node:*`
 * imports, no `config`, no `tracing`. The Chatbot imports it from modules that
 * ship to the browser, so it stays a pure module of types, constants and tiny
 * helpers over plain values.
 *
 * Types stop structural drift; they cannot stop behavioural drift. Protocol
 * conformance is the provider's own test concern (ADR 0016 §Scenario
 * ownership), not a consequence of importing this module.
 */

/* ------------------------------------------------------------------------- *
 * Envelope
 * ------------------------------------------------------------------------- */

/** A JSON-RPC 2.0 request as it crosses the seam. */
export interface RpcRequest {
  jsonrpc: "2.0";
  method: string;
  params: unknown;
  id: number;
}

/** The `error` member of a JSON-RPC 2.0 response. */
export interface RpcErrorObject {
  code: number;
  message: string;
}

/**
 * A JSON-RPC 2.0 response. `id` is `null` when the request id could not be
 * determined from the request (its body did not parse), as the spec requires.
 */
export interface RpcResponse<T = unknown> {
  jsonrpc: "2.0";
  result?: T;
  error?: RpcErrorObject;
  id: number | null;
}

/* ------------------------------------------------------------------------- *
 * Methods
 * ------------------------------------------------------------------------- */

/**
 * Every method the `/rpc` endpoint answers, in dispatch order (ADR 0016).
 *
 * Declared as a value so the union and the runtime guard cannot drift: the
 * dispatch table (`src/transports/rpc-methods.ts`) is typed
 * `Record<RpcMethod, RpcMethodSpec>`, which turns a missing or misspelled entry
 * into a compile error instead of a `-32601` at runtime.
 *
 * The two framing failures are deliberately **not** methods: `-32700` (the body
 * did not parse) and `-32601` (the request named no method this worker serves)
 * describe a request that matched nothing, so they stay outside the table.
 */
export const RPC_METHOD_NAMES = [
  "initializeSession",
  "sendPrompt",
  "getAvailableModels",
  "getSessionMessages",
  "getSessionSnapshot",
  "disposeSession",
  "connectToSession",
  "followUp",
  "clearQueue",
  "steer",
  "cancelRun",
  "getSubagentSession",
  "getSessionStatus",
  "getSessionModel",
  "getSessionThinkingLevel",
  "getSessionSkills",
  "getSessionPrompts",
  "resolvePrompt",
  "setCommentThreadResolved",
] as const;

/** A method name the worker dispatches through its RPC table. */
export type RpcMethod = (typeof RPC_METHOD_NAMES)[number];

/** Whether a value read off the wire names a method of this seam. */
export function isRpcMethod(value: unknown): value is RpcMethod {
  return (
    typeof value === "string" &&
    (RPC_METHOD_NAMES as readonly string[]).includes(value)
  );
}

/* ------------------------------------------------------------------------- *
 * Wire payloads
 * ------------------------------------------------------------------------- */

/**
 * Read position in a session's event log. Sequence numbers are meaningful only
 * within the epoch they were stamped with: a worker restart creates a new log
 * and therefore a new epoch.
 */
export interface Cursor {
  epoch: string;
  seq: number;
}

/**
 * The worker's two queue lists in one value. Single pending message in v1: at
 * most one entry across both lists is ever armed.
 */
export interface PendingQueues {
  steering: string[];
  followUp: string[];
}

export function emptyPendingQueues(): PendingQueues {
  return { steering: [], followUp: [] };
}

/**
 * Defensive string-list read of a wire payload. Non-string entries (malformed
 * payloads, test doubles) are dropped; anything that is not an array reads as
 * empty.
 */
export function stringArrayOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/**
 * Coerce an unknown `PendingQueues`-shaped payload (an RPC result, a snapshot
 * field, a `queue_update` event value) into owned queues. Always returns fresh
 * arrays, never aliases of the input.
 */
export function pendingQueuesOf(value: unknown): PendingQueues {
  if (!value || typeof value !== "object") return emptyPendingQueues();
  const raw = value as { steering?: unknown; followUp?: unknown };
  return {
    steering: stringArrayOf(raw.steering),
    followUp: stringArrayOf(raw.followUp),
  };
}

/** Git status of a file modified during a Turn. */
export type TurnFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked";

/** One project-relative file touched during a Turn. */
export interface TurnChangedFile {
  /** POSIX path relative to the project root. */
  path: string;
  status: TurnFileStatus;
}

/**
 * Where a Comment Thread is anchored. The anchor is immutable for the life of
 * the thread: relocation in the File Browser is computed when the file is read,
 * never written back here.
 */
export type CommentAnchor =
  | {
      kind: "file";
      /** POSIX path relative to the project root. */
      path: string;
      startLine: number;
      endLine: number;
      excerpt: string;
    }
  | {
      kind: "response";
      /** Persisted `messageId` of the assistant message being commented on. */
      messageId: string;
      startLine: number;
      endLine: number;
      excerpt: string;
    };

/** One message inside a Comment Thread, authored by the user or the agent. */
export interface CommentThreadMessage {
  /** Stable, unique id (React key and idempotent replay key). */
  id: string;
  author: "user" | "agent";
  text: string;
  /** PK of the initial user message of the Turn that produced this exchange. */
  userMessageId: string;
  timestamp: number;
}

/** A projected Comment Thread (never stored as a mutable entity). */
export interface CommentThread {
  /** Generated exclusively by the Coding Agent Worker. */
  id: string;
  anchor: CommentAnchor;
  resolved: boolean;
  messages: CommentThreadMessage[];
}

/** A comment submitted from the composer, alongside the prompt. */
export type OutgoingComment =
  | { threadId: string; text: string }
  | { anchor: CommentAnchor; text: string };

/** Structural ceilings shared by the Bridge and the Worker (spec D2). */
export const MAX_COMMENTS_PER_SEND = 25;
export const MAX_COMMENT_TEXT_LENGTH = 8_000;
export const MAX_COMMENT_EXCERPT_LENGTH = 4_000;
export const MAX_COMMENT_EXCERPT_LINES = 120;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPositiveIntegerLine(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function validateCommentAnchorStructure(
  anchor: unknown,
  index: number,
): string | null {
  const prefix = `comments[${index}].anchor`;
  if (!isPlainRecord(anchor)) {
    return `${prefix} must be an object`;
  }
  if (anchor.kind !== "file" && anchor.kind !== "response") {
    return `${prefix}.kind must be 'file' or 'response'`;
  }
  const startLine = anchor.startLine;
  const endLine = anchor.endLine;
  if (
    !isPositiveIntegerLine(startLine) ||
    !isPositiveIntegerLine(endLine) ||
    startLine > endLine
  ) {
    return `${prefix} requires integers 1 <= startLine <= endLine`;
  }
  const excerpt = anchor.excerpt;
  if (typeof excerpt !== "string") {
    return `${prefix}.excerpt must be a string`;
  }
  if (excerpt.length > MAX_COMMENT_EXCERPT_LENGTH) {
    return `${prefix}.excerpt must be at most ${MAX_COMMENT_EXCERPT_LENGTH} characters`;
  }
  if (excerpt.split(/\r\n|\r|\n/).length > MAX_COMMENT_EXCERPT_LINES) {
    return `${prefix}.excerpt must be at most ${MAX_COMMENT_EXCERPT_LINES} lines`;
  }
  if (anchor.kind === "file") {
    if (
      typeof anchor.path !== "string" ||
      !isSafeRelativePath(anchor.path)
    ) {
      return `${prefix}.path must be a safe project-relative path`;
    }
    return null;
  }
  if (typeof anchor.messageId !== "string" || anchor.messageId.length === 0) {
    return `${prefix}.messageId must be a non-empty string`;
  }
  return null;
}

/**
 * Pure structural validation of one outgoing comment (`OutgoingComment`).
 *
 * Shared by the Chatbot Bridge (which rejects malformed requests before any
 * Worker call) and the Worker (which keeps the branch-dependent checks:
 * thread existence, duplicate threadIds, response anchors and open overlaps).
 * Keeping limits and path rules in this isomorphic module prevents drift.
 */
export function validateOutgoingCommentStructure(
  raw: unknown,
  index = 0,
): { ok: true } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `comments[${index}] must be an object` };
  }
  const text = raw.text;
  if (typeof text !== "string" || text.trim().length === 0) {
    return {
      ok: false,
      error: `comments[${index}].text must be a non-empty string`,
    };
  }
  if (text.length > MAX_COMMENT_TEXT_LENGTH) {
    return {
      ok: false,
      error: `comments[${index}].text must be at most ${MAX_COMMENT_TEXT_LENGTH} characters`,
    };
  }
  const hasThreadId = raw.threadId !== undefined;
  const hasAnchor = raw.anchor !== undefined;
  if (hasThreadId === hasAnchor) {
    return {
      ok: false,
      error: `comments[${index}] must provide either threadId or anchor`,
    };
  }
  if (hasThreadId) {
    if (typeof raw.threadId !== "string" || raw.threadId.length === 0) {
      return {
        ok: false,
        error: `comments[${index}].threadId must be a non-empty string`,
      };
    }
    return { ok: true };
  }
  const anchorError = validateCommentAnchorStructure(raw.anchor, index);
  return anchorError ? { ok: false, error: anchorError } : { ok: true };
}

export type OutgoingCommentsValidation =
  | { ok: true; comments: OutgoingComment[] | undefined }
  | { ok: false; error: string };

/** Validate the full `comments` array (an absent value means no comments). */
export function validateOutgoingCommentsStructure(
  raw: unknown,
): OutgoingCommentsValidation {
  if (raw === undefined) return { ok: true, comments: undefined };
  if (!Array.isArray(raw)) {
    return { ok: false, error: "comments must be an array" };
  }
  if (raw.length > MAX_COMMENTS_PER_SEND) {
    return {
      ok: false,
      error: `comments must contain at most ${MAX_COMMENTS_PER_SEND} comments`,
    };
  }
  for (let index = 0; index < raw.length; index += 1) {
    const result = validateOutgoingCommentStructure(raw[index], index);
    if (!result.ok) return result;
  }
  return { ok: true, comments: raw as OutgoingComment[] };
}

/**
 * One normalized comment input persisted on the initial `user` message of a
 * Turn (`message.commentInputs`). Every new thread and every message id is
 * minted by the Worker before persistence (ADR 0019).
 */
export interface CommentInput {
  /** Target thread id (newly minted for a new thread, existing for a reply). */
  threadId: string;
  /** Worker-minted id of the persisted `CommentThreadMessage`. */
  messageId: string;
  /** Immutable anchor of the thread (copied for replies). */
  anchor: CommentAnchor;
  text: string;
  timestamp: number;
}

/**
 * Whether `path` is a safe project-relative POSIX path: non-empty, not
 * absolute, no backslash or NUL, and no `.`/`..`/empty segments. Mirrors the
 * Chatbot's File Browser helper so both sides of the seam agree.
 */
export function isSafeRelativePath(path: string): boolean {
  if (typeof path !== "string") return false;
  if (!path || path.startsWith("/") || path.endsWith("/")) return false;
  if (path.includes("\\") || path.includes("\0")) return false;
  const segments = path.split("/");
  return segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== "..",
  );
}

/**
 * Parameters of `sendPrompt`. Declared here so consumers import the wire shape
 * through `coding-agent/protocol`; the generic message/thinking-level slots let
 * the worker narrow them to its own concrete types without importing the
 * worker's dependency graph into the isomorphic protocol module.
 */
export interface SendPromptParams<
  TMessage = unknown,
  TThinkingLevel = string,
> {
  sessionId: string;
  prompt: string;
  messages?: TMessage[];
  modelId?: string;
  thinkingLevel?: TThinkingLevel;
  /** Set by a Message Edit: the Worker rewinds to that user message first. */
  branchFromMessageId?: string;
  _traceRunId?: string;
  /** Structured comments submitted with this prompt. */
  comments?: OutgoingComment[];
}

/** Parameters of `setCommentThreadResolved`. */
export interface SetCommentThreadResolvedParams {
  sessionId: string;
  project?: string;
  threadId: string;
  resolved: boolean;
}

/** Result of `setCommentThreadResolved`. */
export interface SetCommentThreadResolvedResult {
  threadId: string;
  resolved: boolean;
}

/* ------------------------------------------------------------------------- *
 * Error codes
 * ------------------------------------------------------------------------- */

/**
 * The codes that can travel in a response's `error.code`.
 *
 * The space is deliberately mixed (ADR 0016 §Error framing):
 *
 * - **JSON-RPC 2.0 reserved** (`-32700`, `-32601`, `-32602`, `-32603`) keep the
 *   values every JSON-RPC implementation already understands, so the worker
 *   stays a conforming endpoint.
 * - **Application codes** are the HTTP status the failing request must answer
 *   with (`404`, `409`). This deviates from the spec's advice to keep
 *   application errors inside `-32000..-32099`, and it predates this module:
 *   `QueueConflictError` has always put `409` on the wire, and existing clients
 *   branch on that number. The invariant is worth more than the range: an
 *   application code and the status the client must answer with can never
 *   disagree.
 *
 * `QUEUE_CONFLICT` and `CURSOR_EPOCH_MISMATCH` share `409`: both demand the same
 * HTTP answer, and the method (`followUp`/`steer` vs `connectToSession`) plus
 * the verbatim message already tell the two conditions apart.
 */
export const RpcErrorCode = {
  /** The request body is not valid JSON, or not a JSON-RPC object. */
  PARSE_ERROR: -32700,
  /** The worker has no handler for `method`. */
  METHOD_NOT_FOUND: -32601,
  /** The parameters are missing or malformed (fail-fast validation). */
  INVALID_PARAMS: -32602,
  /** Anything else the worker did not classify. Never leaks a raw driver code. */
  INTERNAL_ERROR: -32603,
  /** The addressed session does not exist (or its message/message target). */
  SESSION_NOT_FOUND: 404,
  /** A turn-state or single-pending conflict: retry once the turn/queue clears. */
  QUEUE_CONFLICT: 409,
  /** The client's cursor belongs to another log epoch: reset and reconnect. */
  CURSOR_EPOCH_MISMATCH: 409,
} as const;

export type RpcErrorCodeValue = (typeof RpcErrorCode)[keyof typeof RpcErrorCode];

const KNOWN_RPC_ERROR_CODES: ReadonlySet<number> = new Set(
  Object.values(RpcErrorCode),
);

/** Whether `code` is one of the codes this seam defines. */
export function isRpcErrorCode(code: number): boolean {
  return KNOWN_RPC_ERROR_CODES.has(code);
}

/**
 * The single code→status table of the seam. `jsonResponse` applies it to every
 * error response, so a failure that reaches the RPC border always carries a
 * status the caller can act on instead of a blanket `200`.
 *
 * `-32700` is the client's fault (a malformed body); `-32601` and `-32603` stay
 * `500` — an unknown method is a protocol mismatch, not a missing resource, and
 * the pre-ADR seam answered it as a server error too.
 */
export function rpcErrorHttpStatus(code: number): number {
  switch (code) {
    case RpcErrorCode.PARSE_ERROR:
    case RpcErrorCode.INVALID_PARAMS:
      return 400;
    case RpcErrorCode.SESSION_NOT_FOUND:
      return 404;
    // Covers CURSOR_EPOCH_MISMATCH too: both application codes are 409.
    case RpcErrorCode.QUEUE_CONFLICT:
      return 409;
    default:
      return 500;
  }
}

/* ------------------------------------------------------------------------- *
 * Typed errors
 * ------------------------------------------------------------------------- */

/**
 * Base class of the worker's own failures. Carrying the code on the error keeps
 * the transport free of `instanceof` chains: `handleRpc`'s terminal catch asks
 * for `error.code`, not for a class.
 */
export class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

/** Fail-fast validation of a request's parameters → `400`. */
export class InvalidParamsError extends RpcError {
  constructor(message: string) {
    super(RpcErrorCode.INVALID_PARAMS, message);
    this.name = "InvalidParamsError";
  }
}

/** The addressed session (or message) does not exist → `404`. */
export class SessionNotFoundError extends RpcError {
  constructor(message = "Session not found") {
    super(RpcErrorCode.SESSION_NOT_FOUND, message);
    this.name = "SessionNotFoundError";
  }
}

/**
 * A turn-state conflict: the request is valid but the session is not in a state
 * that can accept it (a turn is running, no turn is running, a queue is armed)
 * → `409`.
 */
export class ConflictError extends RpcError {
  constructor(message: string) {
    super(RpcErrorCode.QUEUE_CONFLICT, message);
    this.name = "ConflictError";
  }
}

/**
 * The client reconnected with a cursor from another log epoch (a worker restart)
 * → `409`, so the client resets its cursor and reconnects instead of reading a
 * truncated body (ADR 0007's guarantee, repaired by ADR 0016).
 */
export class CursorEpochMismatchError extends ConflictError {
  constructor(message = "Cursor epoch mismatch") {
    super(message);
    this.name = "CursorEpochMismatchError";
  }
}

/**
 * Classify a failure into the code the wire carries.
 *
 * `RpcError` instances answer with their own code. A foreign error is trusted
 * only when its numeric `code` is one this seam defines — the duck-typed branch
 * exists because class identity can be lost across module graphs (external Pi
 * package extensions still load through jiti), and because `QueueConflictError`
 * and completion/queue payloads keep their numeric codes on plain errors.
 * Everything else is an internal error: a driver's private code never reaches
 * the wire.
 */
export function rpcErrorCodeOf(err: unknown): number {
  if (err instanceof RpcError) return err.code;
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "number" && isRpcErrorCode(code)
    ? code
    : RpcErrorCode.INTERNAL_ERROR;
}

/** The JSON-RPC `error` member for a failure, with its classified code. */
export function rpcErrorDetails(err: unknown): RpcErrorObject {
  return {
    code: rpcErrorCodeOf(err),
    message: err instanceof Error ? err.message : String(err),
  };
}

/* ------------------------------------------------------------------------- *
 * Client-side wire reading
 * ------------------------------------------------------------------------- */

/**
 * Read a JSON-RPC `error` out of a response that may be one.
 *
 * Used on the paths where a non-2xx status is expected to carry a JSON-RPC body
 * (every error the worker answers now has a real status), so the caller can
 * rethrow the worker's own code and message instead of a generic status line.
 * Returns `null` for anything that is not a JSON-RPC error body.
 */
export async function readRpcErrorBody(
  response: Response,
): Promise<RpcErrorObject | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const error = (body as { error?: unknown } | null)?.error as
    | { code?: unknown; message?: unknown }
    | undefined;
  if (
    !error ||
    typeof error.code !== "number" ||
    typeof error.message !== "string"
  ) {
    return null;
  }
  return { code: error.code, message: error.message };
}
