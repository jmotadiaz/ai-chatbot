/**
 * The client half of the bridge↔worker wire (`coding-agent/client`).
 *
 * It lives in the worker package because the package that owns the `/rpc`
 * server also owns its client: one PR covers the whole contract and the
 * conformance test can be an internal test of this package instead of an
 * inverted dependency from the consumer.
 *
 * It has **no dependency on any consumer**: the base URL is injected by the
 * composition roots (`new WorkerClient(config.codingAgentWorkerUrl())` in the
 * Chatbot's BFF routes) instead of read from a consumer configuration facade.
 */
import { getTraceLogger } from "tracing";
import type { ThinkingLevel } from "config";
import {
  readRpcErrorBody,
  type CommentThread,
  type Cursor,
  type PendingQueues,
  type RpcErrorObject,
  type RpcRequest,
  type RpcResponse,
  type SendPromptParams,
  type TurnChangedFile,
} from "../protocol";
import { summarizeRpcParams } from "../rpc-trace";

/**
 * The wire shapes are declared once, by the protocol module (ADR 0016); they
 * are re-exported here so the client stays the single import a consumer needs.
 */
export type {
  CommentAnchor,
  CommentInput,
  CommentThread,
  CommentThreadMessage,
  Cursor,
  OutgoingComment,
  PendingQueues,
  RpcErrorObject,
  RpcRequest,
  RpcResponse,
  SendPromptParams,
  SetCommentThreadResolvedParams,
  SetCommentThreadResolvedResult,
  TurnChangedFile,
  TurnFileStatus,
} from "../protocol";

/** Pre-`protocol` names, kept for existing importers. */
export type JsonRpcRequest = RpcRequest;
export type JsonRpcResponse<T = unknown> = RpcResponse<T>;

export interface WorkerModel {
  providerId: string;
  modelId: string;
  label: string;
  levels: ThinkingLevel[];
}

export interface WorkerSkill {
  name: string;
  description: string;
}

export interface PromptInput {
  name: string;
  kind: string;
  description: string;
  required: boolean;
  default?: string;
  enumValues?: string[];
  placeholder?: string;
  render?: string;
}

export interface PromptSummary {
  name: string;
  description: string;
  inputs: PromptInput[];
}

export interface SessionSummary {
  sessionId: string;
  label: string | null;
}

/**
 * A worker-side JSON-RPC failure with its code preserved: an `RpcErrorCode`
 * from the protocol (`409` = the single-pending conflict from
 * `followUp`/`steer`, `404` = missing session, `-32602` = invalid params).
 * Callers read the code via `workerErrorDetails` to pick the matching HTTP
 * status and surface the worker's own message verbatim — never wrapped in a
 * generic status line (US8/US18).
 *
 * `code` stays `number`: a failing worker may still be an older build whose
 * code this client does not know.
 */
export class WorkerRpcError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(`Worker RPC error: ${message}`);
    this.name = "WorkerRpcError";
    this.code = code;
  }
}

export function workerErrorDetails(err: unknown): {
  code?: number;
  message: string;
} {
  if (err instanceof WorkerRpcError) {
    const prefix = "Worker RPC error: ";
    const message = err.message.startsWith(prefix)
      ? err.message.slice(prefix.length)
      : err.message;
    return { code: err.code, message };
  }
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return {
      code: typeof code === "number" ? code : undefined,
      message: err.message,
    };
  }
  return { message: String(err) };
}

export interface WorkerSnapshotMessage {
  id?: string;
  role: string;
  content?: unknown;
  toolCalls?: unknown;
  toolCallId?: string;
  name?: string;
}

/** Pre-`protocol` name for the wire cursor, kept for existing importers. */
export type WorkerSessionCursor = Cursor;

export interface WorkerSessionSnapshot {
  messages: Array<{
    id?: string;
    role: string;
    content: unknown;
    toolCalls?: unknown;
    toolCallId?: string;
  }>;
  cursor: Cursor | null;
  running: boolean;
  /** Mirrors the worker snapshot's pending queues (ticket 04); optional for old workers. */
  pending?: PendingQueues;
  /** Per-turn changed files keyed by anchored `assistantMessageId`; optional for old workers. */
  turnFiles?: Record<string, TurnChangedFile[]>;
  /** Comment threads projected from the active branch; optional for old workers. */
  commentThreads?: CommentThread[];
  /** Thread ids included in the currently running Turn; optional for old workers. */
  activeTurnThreadIds?: string[];
}

export class WorkerClient {
  private baseUrl: string;
  private id = 0;

  /** `baseUrl` is injected by the caller; the client never reads consumer configuration. */
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  /**
   * Framing guard shared by both stream methods: an `application/json` body is
   * never a stream, so a pre-stream rejection (busy Message Edit, unknown
   * session, blocked model) fails loudly here instead of being returned as the
   * stream — which is what once made a rejected turn neither start nor fail.
   *
   * Since ADR 0016 those rejections carry a real HTTP status, so the guard's
   * remaining job is the rollout window: a Chatbot on this build may still talk
   * to an older worker that frames the same rejection as `200` plus a JSON-RPC
   * `error`, and the answer must be identical either way.
   *
   * Throws `WorkerRpcError` with the code preserved so callers can map it to
   * the matching HTTP status; a JSON body that is not a JSON-RPC error (parse
   * failure included) throws with a fragment of the body instead of silently
   * streaming it.
   */
  private async assertNotJsonErrorResponse(
    res: Response,
    method: string,
    traceParams: unknown,
  ): Promise<void> {
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("application/json")) return;

    const text = await res.text();
    const fragment = text.length > 200 ? `${text.slice(0, 200)}…` : text;
    let data: JsonRpcResponse<unknown> | null = null;
    try {
      data = JSON.parse(text) as JsonRpcResponse<unknown>;
    } catch {
      data = null;
    }

    if (!data) {
      throw new Error(
        `Worker ${method} answered ${res.status} with an application/json body that is not JSON: ${fragment}`,
      );
    }
    if (!data.error) {
      throw new Error(
        `Worker ${method} answered ${res.status} with an application/json body that is not a JSON-RPC error: ${fragment}`,
      );
    }

    throw this.rpcFailure(data.error, method, traceParams);
  }

  /**
   * The single translation from the worker's typed error to a `WorkerRpcError`:
   * traces it once and keeps the code, so no path can lose either.
   */
  private rpcFailure(
    error: RpcErrorObject,
    method: string,
    traceParams: unknown,
  ): WorkerRpcError {
    getTraceLogger("bridge").error("rpc.error", {
      method,
      params: traceParams,
      code: error.code,
      message: error.message,
    });
    return new WorkerRpcError(error.message, error.code);
  }

  /**
   * The single answer to a non-2xx status: every worker failure now carries a
   * real HTTP status (ADR 0016), so the body may still be the worker's own
   * JSON-RPC error with its code and message — rethrow that instead of a status
   * line the caller cannot map. A body that is not one falls back to the status.
   */
  private async httpFailure(
    res: Response,
    method: string,
    traceParams: unknown,
  ): Promise<Error> {
    const rpcError = await readRpcErrorBody(res);
    return rpcError
      ? this.rpcFailure(rpcError, method, traceParams)
      : new Error(`Worker request failed: ${res.status} ${res.statusText}`);
  }

  private async call<T>(method: string, params: unknown): Promise<T> {
    const log = getTraceLogger("bridge");
    const id = ++this.id;
    const traceParams = summarizeWorkerRpcParams(method, params);
    const stop = log.startTimer("rpc.call", { method, params: traceParams });

    const body: JsonRpcRequest = { jsonrpc: "2.0", method, params, id };
    const res = await fetch(`${this.baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      log.error("rpc.http_error", { method, params: traceParams, status: res.status, statusText: res.statusText });
      stop();
      throw await this.httpFailure(res, method, traceParams);
    }

    const data = (await res.json()) as JsonRpcResponse<T>;
    if (data.error) {
      stop();
      // The JSON-RPC code travels with the error (409 = single-pending
      // conflict) so callers can map it to the matching HTTP status
      // instead of collapsing everything into a generic 500.
      throw this.rpcFailure(data.error, method, traceParams);
    }

    stop();
    return data.result as T;
  }

  async initializeSession(params: {
    userId: string;
    sessionId?: string;
    project: string;
    modelId?: string;
    _traceRunId?: string;
  }): Promise<{ sessionId: string }> {
    return this.call("initializeSession", params);
  }

  async sendPrompt(
    params: SendPromptParams<WorkerSnapshotMessage, ThinkingLevel>,
  ): Promise<ReadableStream<Uint8Array>> {
    return this.callForStream("sendPrompt", params);
  }

  /**
   * The stream half of the client, shaped like `call<T>` for the JSON methods:
   * id, trace projection, timer, envelope, framing guard, status handling —
   * once, for every RPC that answers with an ndjson stream.
   */
  private async callForStream(
    method: string,
    params: unknown,
  ): Promise<ReadableStream<Uint8Array>> {
    const log = getTraceLogger("bridge");
    const id = ++this.id;
    const traceParams = summarizeWorkerRpcParams(method, params);
    const stop = log.startTimer("rpc.call", { method, params: traceParams });

    const body: JsonRpcRequest = { jsonrpc: "2.0", method, params, id };
    const res = await fetch(`${this.baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    // Before the status check: a JSON body is never a stream. During the
    // rollout window an older worker still frames a pre-stream rejection as
    // `200` + JSON, and the guard answers it with the worker's own code.
    await this.assertNotJsonErrorResponse(res, method, traceParams);

    if (!res.ok) {
      log.error("rpc.http_error", { method, params: traceParams, status: res.status, statusText: res.statusText });
      stop();
      throw await this.httpFailure(res, method, traceParams);
    }

    if (!res.body) {
      log.error("rpc.no_body", { method, params: traceParams });
      stop();
      throw new Error("Worker response has no body");
    }

    stop();
    log.info("rpc.stream_opened", { method, params: traceParams });
    return res.body;
  }

  async getAvailableModels(): Promise<{ models: WorkerModel[] }> {
    return this.call("getAvailableModels", {});
  }

  async getSessionSnapshot(params: {
    sessionId: string;
    project?: string;
    parentSessionId?: string;
  }): Promise<WorkerSessionSnapshot> {
    return this.call("getSessionSnapshot", params);
  }

  async getSubagentSession(params: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<{ subSessionId: string }> {
    return this.call("getSubagentSession", params);
  }

  async connectToSession(params: {
    sessionId: string;
    afterSeq: number;
    epoch: string;
    parentSessionId?: string;
    _traceRunId?: string;
  }): Promise<ReadableStream<Uint8Array>> {
    // A stale cursor epoch is answered `409` before the stream exists (ADR
    // 0016), so the shared path keeps its code and the caller branches on the
    // code, never on the message text.
    return this.callForStream("connectToSession", params);
  }

  async cancelRun(params: { sessionId: string; _traceRunId?: string }): Promise<{
    cancelled: boolean;
    cleared: PendingQueues;
  }> {
    return this.call<{
      cancelled: boolean;
      cleared: PendingQueues;
    }>("cancelRun", params);
  }

  async followUp(params: {
    sessionId: string;
    text: string;
    _traceRunId?: string;
  }): Promise<{
    queued: boolean;
    pending: PendingQueues;
  }> {
    return this.call("followUp", params);
  }

  async clearQueue(params: {
    sessionId: string;
    _traceRunId?: string;
  }): Promise<{
    cleared: PendingQueues;
    pending: PendingQueues;
  }> {
    return this.call("clearQueue", params);
  }

  async steer(params: {
    sessionId: string;
    text: string;
    _traceRunId?: string;
  }): Promise<{
    steered: boolean;
    cleared: PendingQueues;
    pending: PendingQueues;
  }> {
    return this.call("steer", params);
  }

  async getSessionStatus(params: { sessionId: string }): Promise<{ running: boolean }> {
    return this.call<{ running: boolean }>("getSessionStatus", params);
  }

  async setCommentThreadResolved(params: {
    sessionId: string;
    project?: string;
    threadId: string;
    resolved: boolean;
    _traceRunId?: string;
  }): Promise<{ threadId: string; resolved: boolean }> {
    return this.call<{ threadId: string; resolved: boolean }>(
      "setCommentThreadResolved",
      params,
    );
  }

  async getSessionModel(params: {
    sessionId: string;
    project?: string;
  }): Promise<{ model: { providerId: string; modelId: string } | null }> {
    return this.call<{ model: { providerId: string; modelId: string } | null }>(
      "getSessionModel",
      params,
    );
  }

  async getSessionThinkingLevel(params: {
    sessionId: string;
    project?: string;
  }): Promise<{ thinking: { level: string; levels: string[] } | null }> {
    return this.call("getSessionThinkingLevel", params);
  }

  async getSessionSkills(params: {
    sessionId: string;
  }): Promise<{ skills: WorkerSkill[] }> {
    return this.call<{ skills: WorkerSkill[] }>("getSessionSkills", params);
  }

  async getSessionPrompts(params: {
    sessionId: string;
  }): Promise<{ prompts: PromptSummary[] }> {
    return this.call("getSessionPrompts", params);
  }

  async resolvePrompt(params: {
    sessionId: string;
    promptName: string;
    values: Record<string, string>;
  }): Promise<{ text: string }> {
    return this.call("resolvePrompt", params);
  }
}

/**
 * Trace-safe projection of an RPC's params (no prompt text, no resolved values).
 *
 * The projections are declared once, by `../rpc-trace`, and shared with the
 * worker's dispatch table: this is the client's public name for that lookup,
 * not a copy. (The copy this replaced had drifted — it never learned
 * `lastMessagePartCount`, `getSessionMessages` or `disposeSession`.)
 */
export function summarizeWorkerRpcParams(method: string, params: unknown): unknown {
  return summarizeRpcParams(method, params);
}
