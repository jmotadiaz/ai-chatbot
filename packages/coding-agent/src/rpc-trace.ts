/**
 * Trace projections of the RPC payloads: the `rpc.request` / `rpc.response`
 * lines the worker writes, and the `rpc.call` timers the official client
 * writes (`src/client/worker-client.ts`).
 *
 * The projections are declared **once**, here, and consumed from both ends of
 * the seam: the dispatch table (`src/transports/rpc-methods.ts`) spreads each
 * method's pair into its entry, and `summarizeWorkerRpcParams` in the client is
 * now a thin lookup into the same map instead of a hand-kept copy that had
 * already drifted (it never learned `lastMessagePartCount`, `getSessionMessages`
 * or `disposeSession`).
 *
 * The module is deliberately **isomorphic and dependency-free**, like
 * `./protocol`: the client is imported by the Chatbot's route handlers, so it
 * must not drag the worker's workspace/`node:*` graph along. That is the
 * only reason the projections live beside `protocol.ts` instead of inside the
 * table: the table itself imports the workspace.
 *
 * Every projection is a size / count / identifier view. Prompt text, rendered
 * prompt values, attachment payloads and queue contents never enter a trace
 * (ADR 0006, ADR 0016).
 */
import { isRpcMethod, type PendingQueues, type RpcMethod } from "./protocol";

/** The params/result projections of one RPC method. */
export interface RpcTraceSpec {
  /** Trace-safe projection of the method's params. */
  readonly summarizeParams: (params: unknown) => unknown;
  /**
   * Trace-safe projection of the method's JSON result. Total by construction:
   * methods whose result carries nothing traceable use {@link identity}.
   * Streaming methods never reach it — their body is summarised chunk-count by
   * the transport (`worker.response_stream_summary`).
   */
  readonly summarizeResult: (result: unknown) => unknown;
}

type Params = Record<string, unknown>;

function objectOf(value: unknown): Params | null {
  return value && typeof value === "object" ? (value as Params) : null;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Length of a string payload, `0` for anything else (never the payload). */
function textLengthOf(value: unknown): number {
  return typeof value === "string" ? value.length : 0;
}

function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function identity<T>(value: T): T {
  return value;
}

/**
 * Build a params projection. Params that are not an object (a `null` param set
 * is legal on the wire) pass through untouched, exactly as the transport saw
 * them.
 */
function paramsOf(
  project: (
    p: Params,
    sessionId: string | undefined,
    hasTraceRunId: boolean,
  ) => unknown,
): (params: unknown) => unknown {
  return (params) => {
    const p = objectOf(params);
    if (!p) return params;
    return project(p, stringOf(p.sessionId), typeof p._traceRunId === "string");
  };
}

/** Build a result projection; a non-object result passes through untouched. */
function resultOf(
  project: (r: Params) => unknown,
): (result: unknown) => unknown {
  return (result) => {
    const r = objectOf(result);
    if (!r) return result;
    return project(r);
  };
}

/**
 * Params of a method that has no projection of its own: the identifiers and the
 * param names, never the values.
 */
function paramsUntraced(params: unknown): unknown {
  const p = objectOf(params);
  if (!p) return params;
  return {
    sessionId: stringOf(p.sessionId),
    keys: Object.keys(p).sort(),
    hasTraceRunId: typeof p._traceRunId === "string",
  };
}

/**
 * The projections, one entry per method. The dispatch table spreads
 * `RPC_TRACE[method]` into its entry, so the two declarations are checked
 * against each other by the compiler (`Record<RpcMethod, …>`).
 */
export const RPC_TRACE: Record<RpcMethod, RpcTraceSpec> = {
  initializeSession: {
    summarizeParams: paramsOf((p, sessionId, hasTraceRunId) => ({
      sessionId,
      project: stringOf(p.project),
      modelId: stringOf(p.modelId),
      hasTraceRunId,
    })),
    summarizeResult: resultOf((r) => ({ sessionId: r.sessionId })),
  },
  sendPrompt: {
    summarizeParams: paramsOf((p, sessionId, hasTraceRunId) => {
      const messages = Array.isArray(p.messages) ? p.messages : [];
      const lastMessage = messages[messages.length - 1] as
        | { content?: unknown }
        | undefined;
      const lastContent = Array.isArray(lastMessage?.content)
        ? lastMessage.content
        : [];
      return {
        sessionId,
        promptLength: textLengthOf(p.prompt),
        messageCount: messages.length,
        modelId: stringOf(p.modelId),
        thinkingLevel: stringOf(p.thinkingLevel),
        lastMessagePartCount: lastContent.length,
        imageCount: lastContent.filter(
          (c) => (c as { type?: unknown })?.type === "image",
        ).length,
        documentCount: lastContent.filter(
          (c) => (c as { type?: unknown })?.type === "document",
        ).length,
        hasTraceRunId,
      };
    }),
    // Streaming method: the payload is the stream, not a JSON result.
    summarizeResult: identity,
  },
  getAvailableModels: {
    summarizeParams: paramsUntraced,
    summarizeResult: resultOf((r) => ({ modelCount: countOf(r.models) })),
  },
  getSessionMessages: {
    summarizeParams: paramsOf((p, sessionId) => ({
      sessionId,
      project: stringOf(p.project),
      hasParentSessionId: typeof p.parentSessionId === "string",
    })),
    summarizeResult: resultOf((r) => ({ messageCount: countOf(r.messages) })),
  },
  getSessionSnapshot: {
    summarizeParams: paramsOf((p, sessionId) => ({
      sessionId,
      project: stringOf(p.project),
      hasParentSessionId: typeof p.parentSessionId === "string",
    })),
    summarizeResult: resultOf((r) => {
      const cursor = r.cursor as { epoch?: unknown; seq?: unknown } | null;
      const pending = r.pending as PendingQueues | undefined;
      const turnFiles =
        r.turnFiles && typeof r.turnFiles === "object" && !Array.isArray(r.turnFiles)
          ? (r.turnFiles as Record<string, unknown>)
          : null;
      const turnFileEntries = turnFiles ? Object.values(turnFiles) : [];
      const turnFileCount = turnFileEntries.reduce<number>(
        (total, files) => total + countOf(files),
        0,
      );
      return {
        messageCount: countOf(r.messages),
        running: r.running === true,
        cursorSeq:
          cursor && typeof cursor.seq === "number" ? cursor.seq : undefined,
        steeringCount: countOf(pending?.steering),
        followUpCount: countOf(pending?.followUp),
        turnFileTurnCount: turnFileEntries.length,
        turnFileCount,
      };
    }),
  },
  disposeSession: {
    summarizeParams: paramsOf((_p, sessionId, hasTraceRunId) => ({
      sessionId,
      hasTraceRunId,
    })),
    summarizeResult: identity,
  },
  connectToSession: {
    summarizeParams: paramsOf((p, sessionId, hasTraceRunId) => ({
      sessionId,
      afterSeq: typeof p.afterSeq === "number" ? p.afterSeq : undefined,
      epoch: stringOf(p.epoch),
      hasTraceRunId,
    })),
    // Streaming method: the reconnect body is traced by the transport.
    summarizeResult: identity,
  },
  followUp: {
    summarizeParams: paramsOf((p, sessionId, hasTraceRunId) => ({
      sessionId,
      textLength: textLengthOf(p.text),
      hasTraceRunId,
    })),
    summarizeResult: resultOf((r) => {
      const pending = r.pending as PendingQueues | undefined;
      return {
        queued: r.queued === true,
        steeringCount: countOf(pending?.steering),
        followUpCount: countOf(pending?.followUp),
      };
    }),
  },
  clearQueue: {
    summarizeParams: paramsOf((_p, sessionId, hasTraceRunId) => ({
      sessionId,
      hasTraceRunId,
    })),
    summarizeResult: resultOf((r) => {
      const cleared = r.cleared as PendingQueues | undefined;
      const pending = r.pending as PendingQueues | undefined;
      return {
        clearedSteeringCount: countOf(cleared?.steering),
        clearedFollowUpCount: countOf(cleared?.followUp),
        steeringCount: countOf(pending?.steering),
        followUpCount: countOf(pending?.followUp),
      };
    }),
  },
  steer: {
    summarizeParams: paramsOf((p, sessionId, hasTraceRunId) => ({
      sessionId,
      textLength: textLengthOf(p.text),
      hasTraceRunId,
    })),
    summarizeResult: resultOf((r) => {
      const pending = r.pending as PendingQueues | undefined;
      const cleared = r.cleared as PendingQueues | undefined;
      return {
        steered: r.steered === true,
        clearedSteeringCount: countOf(cleared?.steering),
        clearedFollowUpCount: countOf(cleared?.followUp),
        steeringCount: countOf(pending?.steering),
        followUpCount: countOf(pending?.followUp),
      };
    }),
  },
  cancelRun: {
    summarizeParams: paramsOf((_p, sessionId, hasTraceRunId) => ({
      sessionId,
      hasTraceRunId,
    })),
    summarizeResult: resultOf((r) => {
      const cleared = r.cleared as PendingQueues | undefined;
      return {
        cancelled: r.cancelled === true,
        clearedSteeringCount: countOf(cleared?.steering),
        clearedFollowUpCount: countOf(cleared?.followUp),
      };
    }),
  },
  getSubagentSession: {
    summarizeParams: paramsOf((p) => ({
      hasParentSessionId: typeof p.parentSessionId === "string",
      toolCallId: stringOf(p.toolCallId),
    })),
    summarizeResult: identity,
  },
  getSessionStatus: {
    summarizeParams: paramsOf((_p, sessionId, hasTraceRunId) => ({
      sessionId,
      hasTraceRunId,
    })),
    summarizeResult: identity,
  },
  getSessionModel: {
    summarizeParams: paramsOf((p, sessionId) => ({
      sessionId,
      project: stringOf(p.project),
      hasParentSessionId: typeof p.parentSessionId === "string",
    })),
    summarizeResult: resultOf((r) => {
      const model = r.model as { providerId?: unknown; modelId?: unknown } | null;
      return {
        model: model ? `${model.providerId}/${model.modelId}` : null,
      };
    }),
  },
  getSessionThinkingLevel: {
    summarizeParams: paramsOf((p, sessionId) => ({
      sessionId,
      project: stringOf(p.project),
    })),
    summarizeResult: resultOf((r) => {
      const thinking = r.thinking as {
        level?: unknown;
        levels?: unknown;
      } | null;
      return {
        level:
          thinking && typeof thinking.level === "string" ? thinking.level : null,
        levelCount:
          thinking && Array.isArray(thinking.levels) ? thinking.levels.length : 0,
      };
    }),
  },
  getSessionSkills: {
    summarizeParams: paramsOf((_p, sessionId) => ({ sessionId })),
    summarizeResult: resultOf((r) => ({ skillCount: countOf(r.skills) })),
  },
  getSessionPrompts: {
    summarizeParams: paramsUntraced,
    summarizeResult: identity,
  },
  resolvePrompt: {
    summarizeParams: paramsUntraced,
    // The result is the rendered prompt (the caller's `values` interpolated
    // into the template): only its size belongs in the trace.
    summarizeResult: resultOf((r) => ({ textLength: textLengthOf(r.text) })),
  },
  setCommentThreadResolved: {
    summarizeParams: paramsOf((p, sessionId, hasTraceRunId) => ({
      sessionId,
      project: stringOf(p.project),
      threadId: stringOf(p.threadId),
      resolved: typeof p.resolved === "boolean" ? p.resolved : undefined,
      hasTraceRunId,
    })),
    summarizeResult: resultOf((r) => ({
      threadId: stringOf(r.threadId),
      resolved: r.resolved === true,
    })),
  },
};

/** Params of a method the seam does not know (`-32601` path, client fallback). */
export function summarizeUnknownRpcParams(params: unknown): unknown {
  return paramsUntraced(params);
}

/**
 * Trace-safe projection of `method`'s params. The exported entry point for
 * callers that only hold a method *string*: the transport logs the table's own
 * projection, and this lookup is what the client and the trace audits use.
 */
export function summarizeRpcParams(method: string, params: unknown): unknown {
  return isRpcMethod(method)
    ? RPC_TRACE[method].summarizeParams(params)
    : summarizeUnknownRpcParams(params);
}

/** Trace-safe projection of `method`'s result; unlisted methods log verbatim. */
export function summarizeRpcResult(method: string, result: unknown): unknown {
  return isRpcMethod(method)
    ? RPC_TRACE[method].summarizeResult(result)
    : result;
}
