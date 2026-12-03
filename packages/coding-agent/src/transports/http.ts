import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireTraceSink,
  getTraceLogger,
  releaseTraceSink,
  runWithTraceContext,
  setTraceSessionId,
} from "tracing";
import {
  defaultWorkerRuntimeConfig,
  type WorkerRuntimeConfig,
} from "../runtime/runtime-config";
import { createCodingAgentWorkspace } from "../workspace/create-coding-agent-workspace";
import type { CodingAgentWorkspace } from "../workspace/coding-agent-workspace";
import { setSubagentRunner } from "../subagent/subagent-bridge";
import {
  RpcErrorCode,
  isRpcMethod,
  rpcErrorDetails,
  rpcErrorHttpStatus,
  type RpcMethod,
} from "../protocol";
import { summarizeUnknownRpcParams } from "../rpc-trace";
import {
  createRpcMethods,
  type RpcMethodSpec,
} from "./rpc-methods";

/**
 * The RPC trace projections live in `../rpc-trace` (the client reads the same
 * map); the transport re-exports them because it is the module callers look at
 * for the `/rpc` surface.
 */
export { summarizeRpcParams, summarizeRpcResult } from "../rpc-trace";

export interface HttpTransportOptions {
  port: number;
  host?: string;
  /**
   * Worker config override (ADR 0011 §6). The transport is the composition
   * root: it resolves the config once — defaults from the active Environment
   * bundle — and builds the one Coding Agent Workspace from it (ADR 0017).
   * Supply `workspace` instead to inject an already-built instance (tests).
   */
  runtimeConfig?: WorkerRuntimeConfig;
  /** Explicit workspace; wins over `runtimeConfig` when present (tests). */
  workspace?: CodingAgentWorkspace;
}

interface RequestTraceMetadata {
  runId: string;
  sessionId?: string;
  method?: string;
}

export function startHttpTransport(options: HttpTransportOptions) {
  // Composition root: one boot-time workspace owns the frozen config, the
  // catalog, the ModelRuntime, the session registry and Subagent dispatch
  // (ADR 0017). Tests inject their own instance; otherwise the resolved config
  // builds it through the only constructor call site.
  const workspace =
    options.workspace ?? createCodingAgentWorkspace(options.runtimeConfig);
  const methods = createRpcMethods(workspace);
  // Must happen before any session exists: Pi loads the subagent extension
  // when it builds a session runtime, and the extension resolves the runner
  // off globalThis rather than importing it (see subagent-bridge).
  setSubagentRunner(workspace.runSubagent.bind(workspace));

  const server = createServer((req, res) => {
    handleHttpRequest(req, res, methods).catch((err) => {
      console.error("Unhandled error in handleHttpRequest:", err);
    });
  });
  const onListening = () => {
    const host = options.host ?? "localhost";
    console.log(`Coding agent worker listening on http://${host}:${options.port}`);
  };

  if (options.host) {
    server.listen(options.port, options.host, onListening);
  } else {
    server.listen(options.port, onListening);
  }

  return server;
}

async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  methods: Record<RpcMethod, RpcMethodSpec>,
) {
  const log = getTraceLogger("worker");
  try {
    // This port is the machine-facing RPC endpoint only. Artifacts are served by
    // the Chatbot, which reads `codingAgentArtifactsDir` directly.
    if (req.method !== "POST" || req.url !== "/rpc") {
      res.writeHead(404).end("Not found");
      return;
    }

    const body = await readRequestBody(req);
    const { runId, sessionId, method } = parseTraceMetadata(body);
    // The sink is ref-counted per run, not owned by this request: work started
    // here can outlive the response (a prompt turn keeps running after the
    // browser disconnects) and must keep tracing until it really ends.
    const sink = await acquireTraceSink({ runId, truncate: false });

    try {
      await runWithTraceContext({ runId, sessionId, sink }, async () => {
        const response = await handleRpc(body, methods);
        await writeFetchResponseToNode(response, res, { method, sessionId });
      });
    } finally {
      await releaseTraceSink(runId);
    }
  } catch (err) {
    log.error("worker.unhandled_request_error", {
      error: err instanceof Error ? err.stack ?? err.message : String(err),
    });
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal Server Error" }));
    } else if (!res.writableEnded) {
      res.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function parseTraceMetadata(body: string): RequestTraceMetadata {
  try {
    const parsed = JSON.parse(body) as {
      method?: string;
      params?: { _traceRunId?: string; sessionId?: string };
    };
    return {
      runId: parsed.params?._traceRunId ?? crypto.randomUUID(),
      sessionId: parsed.params?.sessionId,
      method: parsed.method,
    };
  } catch {
    return { runId: crypto.randomUUID() };
  }
}

async function writeFetchResponseToNode(
  response: Response,
  res: ServerResponse,
  metadata: { method?: string; sessionId?: string },
): Promise<void> {
  const log = getTraceLogger("worker");
  res.writeHead(
    response.status,
    Object.fromEntries(response.headers.entries()),
  );

  if (!response.body) {
    res.end();
    return;
  }

  const reader = response.body.getReader();
  const stopStream = log.startTimer("worker.response_stream", {
    method: metadata.method,
    sessionId: metadata.sessionId,
    status: response.status,
  });
  let chunkCount = 0;
  let byteCount = 0;
  let closedByClient = false;
  let streamError: unknown;
  const onClose = () => {
    if (!res.writableEnded) {
      closedByClient = true;
      log.warn("worker.response_client_closed", {
        method: metadata.method,
        sessionId: metadata.sessionId,
        chunkCount,
        byteCount,
      });
    }
    reader.cancel().catch(() => {});
  };

  res.on("close", onClose);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunkCount += 1;
      byteCount += value.byteLength;
      res.write(value);
    }
  } catch (err) {
    streamError = err;
    log.warn("worker.response_stream_error", {
      method: metadata.method,
      sessionId: metadata.sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    if (!res.writableEnded) {
      res.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  } finally {
    res.off("close", onClose);
    reader.releaseLock();
    stopStream();
    log.info("worker.response_stream_summary", {
      method: metadata.method,
      sessionId: metadata.sessionId,
      status: response.status,
      chunkCount,
      byteCount,
      closedByClient,
      error: streamError ? String(streamError) : undefined,
    });
    if (!res.writableEnded) {
      res.end();
    }
  }
}

/**
 * Generic dispatcher. `methods` is the RPC table bound to the boot-time
 * workspace; the wire contract (method names, params, results) is unchanged
 * (ADR 0016, ADR 0017).
 */
export async function handleRpc(
  requestBody: string,
  methods: Record<RpcMethod, RpcMethodSpec>,
): Promise<Response> {
  const log = getTraceLogger("worker");
  // Defensive parsing (ticket 10): a malformed body must not take down the
  // process. JSON.parse used to run outside try/catch and destructuring did
  // not validate the type: an empty POST (or `null`) raised an
  // unhandledRejection that killed the worker — and with it the whole pm2
  // app, which listens on the LAN without auth. Contract: always a JSON-RPC
  // Response, never a throw over the body.
  let parsed: unknown;
  try {
    parsed = JSON.parse(requestBody);
  } catch {
    log.warn("rpc.parse_error", { bytes: requestBody.length });
    // JSON-RPC 2.0: the id is null when it cannot be determined from the request.
    return jsonResponse(null, null, {
      code: RpcErrorCode.PARSE_ERROR,
      message: "Parse error: body is not valid JSON",
    });
  }
  if (typeof parsed !== "object" || parsed === null) {
    log.warn("rpc.invalid_request", { type: typeof parsed });
    // JSON-RPC 2.0: the id is null when it cannot be determined from the request.
    return jsonResponse(null, null, {
      code: RpcErrorCode.PARSE_ERROR,
      message: "Parse error: JSON-RPC body must be an object",
    });
  }
  const { method, params, id } = parsed as {
    method: string;
    params: unknown;
    id: number;
  };

  setTraceSessionId(getSessionIdFromParams(params));
  // The table owns every method's trace projection; an unknown method still gets
  // its `rpc.request` line, summarised by the fallback, before `-32601`.
  const spec = isRpcMethod(method) ? methods[method] : undefined;
  log.info("rpc.request", {
    method,
    params: spec ? spec.summarizeParams(params) : summarizeUnknownRpcParams(params),
  });
  const stop = log.startTimer("rpc.duration", { method });

  if (!spec) {
    log.warn("rpc.unknown_method", { method });
    stop();
    return jsonResponse(null, id, {
      code: RpcErrorCode.METHOD_NOT_FOUND,
      message: `Method not found: ${method}`,
    });
  }

  try {
    // Fail-fast params validation. A rejection is a client error the dispatcher
    // can answer directly, so it does not go through the terminal catch (which
    // logs a stack that does not exist for a validation).
    const invalid = spec.validate(params);
    if (invalid) {
      stop();
      return jsonResponse(null, id, rpcErrorDetails(invalid));
    }

    const outcome = await spec.handle(params);
    stop();
    if ("stream" in outcome) {
      return new Response(outcome.stream, {
        headers: { "Content-Type": "application/x-ndjson" },
      });
    }
    log.info("rpc.response", {
      method,
      result: spec.summarizeResult(outcome.result),
    });
    return jsonResponse(outcome.result, id);
  } catch (err) {
    // The failure keeps the code it was thrown with (ADR 0016): a typed
    // `InvalidParamsError`/`SessionNotFoundError`/`ConflictError` or a typed
    // `QueueConflictError`; anything unclassified becomes the internal error.
    // A handler's own pre-stream throws (the turn runner's busy/session/model
    // guards) land here, which is why the failure can carry a real HTTP status
    // instead of a `200` with the error buried in the body.
    const error = rpcErrorDetails(err);
    log.error("rpc.error", {
      method,
      code: error.code,
      message: error.message,
      stack: err instanceof Error ? err.stack : undefined,
    });
    stop();
    return jsonResponse(null, id, error);
  }
}

function getSessionIdFromParams(params: unknown): string | undefined {
  if (!params || typeof params !== "object") return undefined;
  const sessionId = (params as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" ? sessionId : undefined;
}

function jsonResponse(
  result: unknown,
  id: number | null,
  error?: { code: number; message: string },
) {
  const body: {
    jsonrpc: "2.0";
    result?: unknown;
    error?: { code: number; message: string };
    id: number | null;
  } = {
    jsonrpc: "2.0",
    id,
  };
  if (error) {
    body.error = error;
  } else {
    body.result = result;
  }
  // The status is derived from the error code, never passed in: the seam keeps
  // one code→status table (`rpcErrorHttpStatus`), so an error response can
  // never come back as a `200` that a client mistakes for a stream body.
  const status = error ? rpcErrorHttpStatus(error.code) : 200;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parsePort(): number {
  return defaultWorkerRuntimeConfig().workerPort;
}

function isMainModule(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint
    ? resolve(entrypoint) === fileURLToPath(import.meta.url)
    : false;
}

if (isMainModule()) {
  startHttpTransport({ port: parsePort() });
}
