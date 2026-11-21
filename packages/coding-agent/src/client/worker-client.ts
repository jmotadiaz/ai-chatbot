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
  type Cursor,
  type PendingQueues,
  type RpcRequest,
  type RpcResponse,
} from "../protocol";

/**
 * The wire shapes are declared once, by the protocol module (ADR 0016); they
 * are re-exported here so the client stays the single import a consumer needs.
 */
export type {
  Cursor,
  PendingQueues,
  RpcErrorObject,
  RpcRequest,
  RpcResponse,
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
   * never a stream. Until the worker answers pre-stream rejections with a real
   * HTTP status, a reject (busy Message Edit, unknown session, blocked model)
   * arrives as `200` plus a JSON-RPC `error`, and returning that body as the
   * stream is what made a rejected turn neither start nor fail.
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

    getTraceLogger("bridge").error("rpc.error", {
      method,
      params: traceParams,
      code: data.error.code,
      message: data.error.message,
    });
    throw new WorkerRpcError(data.error.message, data.error.code);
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
      // Every worker error now carries a real HTTP status, so a non-2xx answer
      // may still be a JSON-RPC error with the worker's own code and message.
      // Re-throw that instead of a status line the caller cannot map.
      const rpcError = await readRpcErrorBody(res);
      if (rpcError) {
        throw new WorkerRpcError(rpcError.message, rpcError.code);
      }
      throw new Error(`Worker request failed: ${res.status} ${res.statusText}`);
    }

    const data = (await res.json()) as JsonRpcResponse<T>;
    if (data.error) {
      log.error("rpc.error", { method, params: traceParams, code: data.error.code, message: data.error.message });
      stop();
      // The JSON-RPC code travels with the error (409 = single-pending
      // conflict) so callers can map it to the matching HTTP status
      // instead of collapsing everything into a generic 500.
      throw new WorkerRpcError(data.error.message, data.error.code);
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

  async sendPrompt(params: {
    sessionId: string;
    prompt: string;
    messages?: WorkerSnapshotMessage[];
    modelId?: string;
    thinkingLevel?: ThinkingLevel;
    /** Set by a Message Edit: the worker rewinds to that user message first. */
    branchFromMessageId?: string;
    _traceRunId?: string;
  }): Promise<ReadableStream<Uint8Array>> {
    const log = getTraceLogger("bridge");
    const id = ++this.id;
    const traceParams = summarizeWorkerRpcParams("sendPrompt", params);
    const stop = log.startTimer("rpc.call", { method: "sendPrompt", params: traceParams });

    const body: JsonRpcRequest = {
      jsonrpc: "2.0",
      method: "sendPrompt",
      params,
      id,
    };
    const res = await fetch(`${this.baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    // Before the status check: a typed rejection may also carry a real status
    // once the worker stops framing pre-stream errors as 200 + JSON.
    await this.assertNotJsonErrorResponse(res, "sendPrompt", traceParams);

    if (!res.ok) {
      log.error("rpc.http_error", { method: "sendPrompt", params: traceParams, status: res.status, statusText: res.statusText });
      stop();
      throw new Error(`Worker request failed: ${res.status} ${res.statusText}`);
    }

    if (!res.body) {
      log.error("rpc.no_body", { method: "sendPrompt", params: traceParams });
      stop();
      throw new Error("Worker response has no body");
    }

    stop();
    log.info("rpc.stream_opened", { method: "sendPrompt", params: traceParams });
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
    const log = getTraceLogger("bridge");
    const id = ++this.id;
    const traceParams = summarizeWorkerRpcParams("connectToSession", params);
    const stop = log.startTimer("rpc.call", { method: "connectToSession", params: traceParams });

    const body: JsonRpcRequest = {
      jsonrpc: "2.0",
      method: "connectToSession",
      params,
      id,
    };
    const res = await fetch(`${this.baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    // Same framing decision as `sendPrompt`: one guard, both stream methods.
    await this.assertNotJsonErrorResponse(res, "connectToSession", traceParams);

    if (!res.ok) {
      log.error("rpc.http_error", { method: "connectToSession", params: traceParams, status: res.status });
      stop();
      // A pre-stream failure (a stale cursor epoch is answered `409` before the
      // stream exists, ADR 0016) arrives as a JSON-RPC error body on a non-2xx
      // status: keep its code so the caller branches on the code, never on the
      // message text.
      const rpcError = await readRpcErrorBody(res);
      if (rpcError) {
        throw new WorkerRpcError(rpcError.message, rpcError.code);
      }
      throw new Error(`Worker request failed: ${res.status}`);
    }
    if (!res.body) {
      log.error("rpc.no_body", { method: "connectToSession", params: traceParams });
      stop();
      throw new Error("Worker response has no body");
    }
    stop();
    log.info("rpc.stream_opened", { method: "connectToSession", params: traceParams });
    return res.body;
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
 * Local copy for now; a later ticket derives it from the worker's declarative
 * RPC table.
 */
export function summarizeWorkerRpcParams(method: string, params: unknown): unknown {
  if (!params || typeof params !== "object") return params;
  const p = params as Record<string, unknown>;
  const sessionId = typeof p.sessionId === "string" ? p.sessionId : undefined;
  const hasTraceRunId = typeof p._traceRunId === "string";

  switch (method) {
    case "initializeSession":
      return {
        sessionId,
        project: typeof p.project === "string" ? p.project : undefined,
        modelId: typeof p.modelId === "string" ? p.modelId : undefined,
        hasTraceRunId,
      };
    case "sendPrompt": {
      const messages = Array.isArray(p.messages) ? p.messages : [];
      const lastMessage = messages[messages.length - 1] as
        | { content?: unknown }
        | undefined;
      const lastContent = Array.isArray(lastMessage?.content)
        ? lastMessage.content
        : [];
      return {
        sessionId,
        promptLength: typeof p.prompt === "string" ? p.prompt.length : 0,
        messageCount: messages.length,
        modelId: typeof p.modelId === "string" ? p.modelId : undefined,
        thinkingLevel:
          typeof p.thinkingLevel === "string" ? p.thinkingLevel : undefined,
        imageCount: lastContent.filter(
          (c) => (c as { type?: unknown })?.type === "image",
        ).length,
        documentCount: lastContent.filter(
          (c) => (c as { type?: unknown })?.type === "document",
        ).length,
        hasTraceRunId,
      };
    }
    case "getSessionSnapshot":
    case "getSessionModel":
      return {
        sessionId,
        project: typeof p.project === "string" ? p.project : undefined,
        hasParentSessionId: typeof p.parentSessionId === "string",
      };
    case "getSessionThinkingLevel":
      return {
        sessionId,
        project: typeof p.project === "string" ? p.project : undefined,
      };
    case "getSubagentSession":
      return {
        hasParentSessionId: typeof p.parentSessionId === "string",
        toolCallId: typeof p.toolCallId === "string" ? p.toolCallId : undefined,
      };
    case "cancelRun":
    case "getSessionStatus":
    case "getSessionSkills":
      return { sessionId, hasTraceRunId };
    case "followUp":
      return {
        sessionId,
        textLength: typeof p.text === "string" ? p.text.length : 0,
        hasTraceRunId,
      };
    case "steer":
      return {
        sessionId,
        textLength: typeof p.text === "string" ? p.text.length : 0,
        hasTraceRunId,
      };
    case "clearQueue":
      return { sessionId, hasTraceRunId };
    case "connectToSession":
      return {
        sessionId,
        afterSeq: typeof p.afterSeq === "number" ? p.afterSeq : undefined,
        epoch: typeof p.epoch === "string" ? p.epoch : undefined,
        hasTraceRunId,
      };
    default:
      return { sessionId, keys: Object.keys(p).sort(), hasTraceRunId };
  }
}
