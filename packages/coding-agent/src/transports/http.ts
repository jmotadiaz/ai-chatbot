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
import type { ThinkingLevel } from "../runtime/gateway-catalog";
import {
  defaultWorkerRuntimeConfig,
  resolveWorkerRuntimeConfig,
  type WorkerRuntimeConfig,
} from "../runtime/runtime-config";
import { setWorkerRuntimeConfig } from "../runtime/runtime-overrides";
import {
  getOrCreateSession,
  sendPrompt,
  followUp,
  clearQueue,
  steer,
  getAvailableModels,
  disposeSession,
  getSessionMessages,
  getSessionSnapshot,
  connectToSession,
  cancelRun,
  getSessionStatus,
  getSubagentSessionForToolCall,
  getSessionModel,
  getSessionThinkingLevel,
  getSessionSkills,
  runSubagent,
  getSessionPrompts,
  resolvePrompt,
} from "../session/session-manager";
import { setSubagentRunner } from "../subagent/subagent-bridge";
import { RpcErrorCode, rpcErrorDetails, rpcErrorHttpStatus } from "../protocol";
import type { PendingQueues } from "../session/pending-queues";

export interface HttpTransportOptions {
  port: number;
  host?: string;
  /**
   * Worker config override (ADR 0011 §6). The transport is the composition
   * root: it resolves the config once — defaults from the active Environment
   * bundle via `defaultWorkerRuntimeConfig()` — and registers it process-wide
   * for the session-manager facade and the Pi extensions. Tests inject their
   * sandbox here.
   */
  runtimeConfig?: WorkerRuntimeConfig;
}

interface RequestTraceMetadata {
  runId: string;
  sessionId?: string;
  method?: string;
}

export function startHttpTransport(options: HttpTransportOptions) {
  // Composition root: resolve the worker config once and make it the
  // process-wide default for every module-level singleton downstream
  // (sessionRegistry, turnRunner, runSubagent, the artifacts extension).
  const runtimeConfig = resolveWorkerRuntimeConfig(options.runtimeConfig);
  setWorkerRuntimeConfig(runtimeConfig);
  // Must happen before any session exists: Pi loads the subagent extension
  // when it builds a session runtime, and the extension resolves the runner
  // off globalThis rather than importing it (see subagent-bridge).
  setSubagentRunner(runSubagent);

  const server = createServer((req, res) => {
    handleHttpRequest(req, res).catch((err) => {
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

async function handleHttpRequest(req: IncomingMessage, res: ServerResponse) {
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
        const response = await handleRpc(body);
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

export async function handleRpc(requestBody: string): Promise<Response> {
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
  log.info("rpc.request", { method, params: summarizeRpcParams(method, params) });
  const stop = log.startTimer("rpc.duration", { method });

  try {
    let result: unknown;

    switch (method) {
      case "initializeSession": {
        result = await getOrCreateSession(
          params as {
            userId: string;
            sessionId?: string;
            project: string;
            modelId?: string;
            thinkingLevel?: ThinkingLevel;
          },
        );
        setTraceSessionId(
          (result as { sessionId?: string } | undefined)?.sessionId,
        );
        break;
      }
      case "sendPrompt": {
        const { sessionId, prompt, messages, _traceRunId, modelId, thinkingLevel, branchFromMessageId } =
          params as {
            sessionId: string;
            prompt: string;
            messages?: Array<{
              id?: string;
              role: string;
              content?: unknown;
              toolCalls?: unknown;
              toolCallId?: string;
              name?: string;
            }>;
            _traceRunId?: string;
            modelId?: string;
            thinkingLevel?: ThinkingLevel;
            branchFromMessageId?: string;
          };
        if (branchFromMessageId !== undefined && typeof branchFromMessageId !== "string") {
          result = null;
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "sendPrompt branchFromMessageId must be a string",
          });
        }
        const stream = await sendPrompt(sessionId, prompt, messages, _traceRunId, {
          modelId,
          thinkingLevel,
          branchFromMessageId,
        });
        stop();
        return new Response(stream, {
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      case "getAvailableModels": {
        result = { models: await getAvailableModels() };
        break;
      }
      case "getSessionMessages": {
        const { sessionId, project, parentSessionId } = params as {
          sessionId: string;
          project?: string;
          parentSessionId?: string;
        };
        result = {
          messages: await getSessionMessages(sessionId, project, parentSessionId),
        };
        break;
      }
      case "getSessionSnapshot": {
        const { sessionId, project, parentSessionId } = params as {
          sessionId: string;
          project?: string;
          parentSessionId?: string;
        };
        result = await getSessionSnapshot(sessionId, project, parentSessionId);
        break;
      }
      case "disposeSession": {
        const { sessionId } = params as { sessionId: string };
        await disposeSession(sessionId);
        result = null;
        break;
      }
      case "connectToSession": {
        const { sessionId, afterSeq, epoch, parentSessionId } = params as {
          sessionId: string;
          afterSeq?: number;
          epoch?: string;
          parentSessionId?: string;
        };
        if (typeof afterSeq !== "number" || typeof epoch !== "string") {
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "afterSeq and epoch are required",
          });
        }
        const stream = await connectToSession(
          sessionId,
          { epoch, seq: afterSeq },
          parentSessionId,
        );
        stop();
        return new Response(stream, {
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      case "followUp": {
        const { sessionId, text, modelId, thinkingLevel } = params as {
          sessionId?: unknown;
          text?: unknown;
          modelId?: unknown;
          thinkingLevel?: unknown;
        };
        // Queue operations never carry turn config: a model or thinking
        // change mid-turn would be silently ignored until the next turn,
        // so it is rejected fail-fast instead of pretending to apply.
        if (modelId !== undefined || thinkingLevel !== undefined) {
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "followUp does not accept modelId or thinkingLevel; they travel with the next prompt",
          });
        }
        if (typeof sessionId !== "string" || typeof text !== "string") {
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "sessionId and text are required",
          });
        }
        result = await followUp(sessionId, text);
        break;
      }
      case "clearQueue": {
        const { sessionId } = params as { sessionId?: unknown };
        if (typeof sessionId !== "string") {
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "sessionId is required",
          });
        }
        result = await clearQueue(sessionId);
        break;
      }
      case "steer": {
        const { sessionId, text, modelId, thinkingLevel } = params as {
          sessionId?: unknown;
          text?: unknown;
          modelId?: unknown;
          thinkingLevel?: unknown;
        };
        // Same guard as followUp: queue operations never carry turn config.
        if (modelId !== undefined || thinkingLevel !== undefined) {
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "steer does not accept modelId or thinkingLevel; they travel with the next prompt",
          });
        }
        if (typeof sessionId !== "string" || typeof text !== "string") {
          stop();
          return jsonResponse(null, id, {
            code: RpcErrorCode.INVALID_PARAMS,
            message: "sessionId and text are required",
          });
        }
        result = await steer(sessionId, text);
        break;
      }
      case "cancelRun": {
        const { sessionId } = params as { sessionId: string };
        result = await cancelRun(sessionId);
        break;
      }
      case "getSubagentSession": {
        const { parentSessionId, toolCallId } = params as {
          parentSessionId: string;
          toolCallId: string;
        };
        result = await getSubagentSessionForToolCall(parentSessionId, toolCallId);
        break;
      }
      case "getSessionStatus": {
        const { sessionId, parentSessionId } = params as {
          sessionId: string;
          parentSessionId?: string;
        };
        result = await getSessionStatus(sessionId, parentSessionId);
        break;
      }
      case "getSessionModel": {
        const { sessionId, project } = params as {
          sessionId: string;
          project?: string;
        };
        result = { model: await getSessionModel(sessionId, project) };
        break;
      }
      case "getSessionThinkingLevel": {
        const { sessionId, project } = params as {
          sessionId: string;
          project?: string;
        };
        result = {
          thinking: await getSessionThinkingLevel(sessionId, project),
        };
        break;
      }
      case "getSessionSkills": {
        const { sessionId } = params as { sessionId: string };
        result = { skills: getSessionSkills(sessionId) };
        break;
      }
      case "getSessionPrompts": {
        const { sessionId } = params as { sessionId: string };
        result = { prompts: getSessionPrompts(sessionId) };
        break;
      }
      case "resolvePrompt": {
        const { sessionId, promptName, values } = params as {
          sessionId: string;
          promptName: string;
          values: Record<string, string>;
        };
        result = resolvePrompt(sessionId, promptName, values);
        break;
      }
      default: {
        log.warn("rpc.unknown_method", { method });
        stop();
        return jsonResponse(null, id, {
          code: RpcErrorCode.METHOD_NOT_FOUND,
          message: `Method not found: ${method}`,
        });
      }
    }

    stop();
    log.info("rpc.response", { method, result: summarizeRpcResult(method, result) });
    return jsonResponse(result, id);
  } catch (err) {
    // The failure keeps the code it was thrown with (ADR 0016): a typed
    // `InvalidParamsError`/`SessionNotFoundError`/`ConflictError` or a typed
    // `QueueConflictError`; anything unclassified becomes the internal error.
    // The pre-stream validations of `sendPrompt`/`connectToSession` land here,
    // which is why the failure can carry a real HTTP status instead of a `200`.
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

export function summarizeRpcParams(method: string, params: unknown): unknown {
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
        lastMessagePartCount: lastContent.length,
        imageCount: lastContent.filter(
          (c) => (c as { type?: unknown })?.type === "image",
        ).length,
        documentCount: lastContent.filter(
          (c) => (c as { type?: unknown })?.type === "document",
        ).length,
        hasTraceRunId,
      };
    }
    case "getSessionMessages":
      return {
        sessionId,
        project: typeof p.project === "string" ? p.project : undefined,
        hasParentSessionId: typeof p.parentSessionId === "string",
      };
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
    case "getSessionSkills":
      return { sessionId };
    case "getSubagentSession":
      return {
        hasParentSessionId: typeof p.parentSessionId === "string",
        toolCallId: typeof p.toolCallId === "string" ? p.toolCallId : undefined,
      };
    case "disposeSession":
    case "cancelRun":
    case "getSessionStatus":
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

export function summarizeRpcResult(method: string, result: unknown): unknown {
  if (!result || typeof result !== "object") return result;
  const r = result as Record<string, unknown>;
  switch (method) {
    case "initializeSession":
      return {
        sessionId: r.sessionId,
      };
    case "getAvailableModels":
      return {
        modelCount: Array.isArray(r.models) ? r.models.length : 0,
      };
    case "getSessionMessages":
      return {
        messageCount: Array.isArray(r.messages) ? r.messages.length : 0,
      };
    case "getSessionSnapshot": {
      const cursor = r.cursor as { epoch?: unknown; seq?: unknown } | null;
      const pending = r.pending as PendingQueues | undefined;
      return {
        messageCount: Array.isArray(r.messages) ? r.messages.length : 0,
        running: r.running === true,
        cursorSeq: cursor && typeof cursor.seq === "number" ? cursor.seq : undefined,
        steeringCount: Array.isArray(pending?.steering) ? pending.steering.length : 0,
        followUpCount: Array.isArray(pending?.followUp) ? pending.followUp.length : 0,
      };
    }
    case "followUp": {
      const pending = r.pending as PendingQueues | undefined;
      return {
        queued: r.queued === true,
        steeringCount: Array.isArray(pending?.steering) ? pending.steering.length : 0,
        followUpCount: Array.isArray(pending?.followUp) ? pending.followUp.length : 0,
      };
    }
    case "steer": {
      const pending = r.pending as PendingQueues | undefined;
      const cleared = r.cleared as PendingQueues | undefined;
      return {
        steered: r.steered === true,
        clearedSteeringCount: Array.isArray(cleared?.steering) ? cleared.steering.length : 0,
        clearedFollowUpCount: Array.isArray(cleared?.followUp) ? cleared.followUp.length : 0,
        steeringCount: Array.isArray(pending?.steering) ? pending.steering.length : 0,
        followUpCount: Array.isArray(pending?.followUp) ? pending.followUp.length : 0,
      };
    }
    case "clearQueue": {
      const cleared = r.cleared as PendingQueues | undefined;
      const pending = r.pending as PendingQueues | undefined;
      return {
        clearedSteeringCount: Array.isArray(cleared?.steering) ? cleared.steering.length : 0,
        clearedFollowUpCount: Array.isArray(cleared?.followUp) ? cleared.followUp.length : 0,
        steeringCount: Array.isArray(pending?.steering) ? pending.steering.length : 0,
        followUpCount: Array.isArray(pending?.followUp) ? pending.followUp.length : 0,
      };
    }
    case "cancelRun": {
      const cleared = r.cleared as PendingQueues | undefined;
      return {
        cancelled: r.cancelled === true,
        clearedSteeringCount: Array.isArray(cleared?.steering) ? cleared.steering.length : 0,
        clearedFollowUpCount: Array.isArray(cleared?.followUp) ? cleared.followUp.length : 0,
      };
    }
    case "getSessionModel": {
      const model = r.model as { providerId?: unknown; modelId?: unknown } | null;
      return {
        model: model ? `${model.providerId}/${model.modelId}` : null,
      };
    }
    case "getSessionThinkingLevel": {
      const thinking = r.thinking as { level?: unknown; levels?: unknown } | null;
      return {
        level: thinking && typeof thinking.level === "string" ? thinking.level : null,
        levelCount:
          thinking && Array.isArray(thinking.levels) ? thinking.levels.length : 0,
      };
    }
    case "resolvePrompt":
      // The result is the rendered prompt (the caller's `values` interpolated
      // into the template): only its size belongs in the trace.
      return {
        textLength: typeof r.text === "string" ? r.text.length : 0,
      };
    case "getSessionSkills":
      return {
        skillCount: Array.isArray(r.skills) ? r.skills.length : 0,
      };
    default:
      return result;
  }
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
