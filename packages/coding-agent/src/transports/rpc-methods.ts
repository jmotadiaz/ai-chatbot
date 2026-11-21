/**
 * The worker's declarative RPC table (ADR 0016).
 *
 * One entry per method, with its four faces side by side: params validation,
 * the handler, and the trace projections of the params and the result. The
 * dispatcher (`handleRpc` in `./http.ts`) is generic — parse the body, look the
 * method up, validate, handle, then answer with the stream or the JSON-RPC
 * result — so adding a method means adding an entry here and never touching the
 * transport.
 *
 * Two facts are deliberate:
 *
 * - **The trace pair is spread from `../rpc-trace`**, not written here. The
 *   official client reports the same projections and must import them without
 *   dragging this module's `session-manager` (and its `node:*` graph) into the
 *   client bundle; `../rpc-trace` is dependency-free, so it can own that
 *   declaration and both halves read it.
 * - **`-32700` and `-32601` are not entries.** An unparseable body and a method
 *   this worker does not serve name no method at all, so they stay framing
 *   failures of the dispatcher.
 *
 * `validate` returns a typed `RpcError` or `null`; `null` means the handler's
 * own typed throws are the validation (e.g. `SessionNotFoundError` from a
 * session lookup). Both routes end in the same code→status mapping
 * (`rpcErrorHttpStatus`), so a failure can never answer `200`.
 */
import { InvalidParamsError, type RpcError, type RpcMethod } from "../protocol";
import { RPC_TRACE, type RpcTraceSpec } from "../rpc-trace";
import type { ThinkingLevel } from "../runtime/gateway-catalog";
import {
  cancelRun,
  clearQueue,
  connectToSession,
  disposeSession,
  followUp,
  getAvailableModels,
  getOrCreateSession,
  getSessionMessages,
  getSessionModel,
  getSessionPrompts,
  getSessionSkills,
  getSessionSnapshot,
  getSessionStatus,
  getSessionThinkingLevel,
  getSubagentSessionForToolCall,
  resolvePrompt,
  sendPrompt,
  steer,
} from "../session/session-manager";
import { setTraceSessionId } from "tracing";

/**
 * What a handler answers. `stream` is written to the socket as
 * `application/x-ndjson` (the prompt and reconnect bodies); `result` is wrapped
 * into a JSON-RPC response by the dispatcher.
 */
export type RpcOutcome =
  | { readonly result: unknown }
  | { readonly stream: ReadableStream<Uint8Array> };

/** One method of the seam: its validation, its handler and its trace views. */
export interface RpcMethodSpec extends RpcTraceSpec {
  /** Fail-fast param validation; `null` when the handler's typed throws decide. */
  validate(params: unknown): RpcError | null;
  handle(params: unknown): Promise<RpcOutcome>;
}

/** No param validation beyond what the handler itself enforces. */
function accept(): null {
  return null;
}

export const RPC_METHODS: Record<RpcMethod, RpcMethodSpec> = {
  initializeSession: {
    ...RPC_TRACE.initializeSession,
    validate: accept,
    handle: async (params) => {
      const result = await getOrCreateSession(
        params as {
          userId: string;
          sessionId?: string;
          project: string;
          modelId?: string;
          thinkingLevel?: ThinkingLevel;
        },
      );
      // The worker's own trace writer switches to the new session from here on.
      setTraceSessionId(result?.sessionId);
      return { result };
    },
  },
  sendPrompt: {
    ...RPC_TRACE.sendPrompt,
    validate: (params) => {
      const { branchFromMessageId } = params as {
        branchFromMessageId?: unknown;
      };
      return branchFromMessageId !== undefined &&
        typeof branchFromMessageId !== "string"
        ? new InvalidParamsError(
            "sendPrompt branchFromMessageId must be a string",
          )
        : null;
    },
    handle: async (params) => {
      const {
        sessionId,
        prompt,
        messages,
        _traceRunId,
        modelId,
        thinkingLevel,
        branchFromMessageId,
      } = params as {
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
      return {
        stream: await sendPrompt(sessionId, prompt, messages, _traceRunId, {
          modelId,
          thinkingLevel,
          branchFromMessageId,
        }),
      };
    },
  },
  getAvailableModels: {
    ...RPC_TRACE.getAvailableModels,
    validate: accept,
    handle: async () => ({ result: { models: await getAvailableModels() } }),
  },
  getSessionMessages: {
    ...RPC_TRACE.getSessionMessages,
    validate: accept,
    handle: async (params) => {
      const { sessionId, project, parentSessionId } = params as {
        sessionId: string;
        project?: string;
        parentSessionId?: string;
      };
      return {
        result: {
          messages: await getSessionMessages(sessionId, project, parentSessionId),
        },
      };
    },
  },
  getSessionSnapshot: {
    ...RPC_TRACE.getSessionSnapshot,
    validate: accept,
    handle: async (params) => {
      const { sessionId, project, parentSessionId } = params as {
        sessionId: string;
        project?: string;
        parentSessionId?: string;
      };
      return {
        result: await getSessionSnapshot(sessionId, project, parentSessionId),
      };
    },
  },
  disposeSession: {
    ...RPC_TRACE.disposeSession,
    validate: accept,
    handle: async (params) => {
      const { sessionId } = params as { sessionId: string };
      await disposeSession(sessionId);
      return { result: null };
    },
  },
  connectToSession: {
    ...RPC_TRACE.connectToSession,
    validate: (params) => {
      const { afterSeq, epoch } = params as {
        afterSeq?: unknown;
        epoch?: unknown;
      };
      return typeof afterSeq !== "number" || typeof epoch !== "string"
        ? new InvalidParamsError("afterSeq and epoch are required")
        : null;
    },
    handle: async (params) => {
      // `validate` above guarantees the cursor is present and well typed.
      const { sessionId, afterSeq, epoch, parentSessionId } = params as {
        sessionId: string;
        afterSeq: number;
        epoch: string;
        parentSessionId?: string;
      };
      return {
        stream: await connectToSession(
          sessionId,
          { epoch, seq: afterSeq },
          parentSessionId,
        ),
      };
    },
  },
  followUp: {
    ...RPC_TRACE.followUp,
    validate: (params) => {
      const { sessionId, text, modelId, thinkingLevel } = params as {
        sessionId?: unknown;
        text?: unknown;
        modelId?: unknown;
        thinkingLevel?: unknown;
      };
      // Queue operations never carry turn config: a model or thinking change
      // mid-turn would be silently ignored until the next turn, so it is
      // rejected fail-fast instead of pretending to apply.
      if (modelId !== undefined || thinkingLevel !== undefined) {
        return new InvalidParamsError(
          "followUp does not accept modelId or thinkingLevel; they travel with the next prompt",
        );
      }
      return typeof sessionId !== "string" || typeof text !== "string"
        ? new InvalidParamsError("sessionId and text are required")
        : null;
    },
    handle: async (params) => {
      const { sessionId, text } = params as { sessionId: string; text: string };
      return { result: await followUp(sessionId, text) };
    },
  },
  clearQueue: {
    ...RPC_TRACE.clearQueue,
    validate: (params) => {
      const { sessionId } = params as { sessionId?: unknown };
      return typeof sessionId !== "string"
        ? new InvalidParamsError("sessionId is required")
        : null;
    },
    handle: async (params) => {
      const { sessionId } = params as { sessionId: string };
      return { result: await clearQueue(sessionId) };
    },
  },
  steer: {
    ...RPC_TRACE.steer,
    validate: (params) => {
      const { sessionId, text, modelId, thinkingLevel } = params as {
        sessionId?: unknown;
        text?: unknown;
        modelId?: unknown;
        thinkingLevel?: unknown;
      };
      // Same guard as followUp: queue operations never carry turn config.
      if (modelId !== undefined || thinkingLevel !== undefined) {
        return new InvalidParamsError(
          "steer does not accept modelId or thinkingLevel; they travel with the next prompt",
        );
      }
      return typeof sessionId !== "string" || typeof text !== "string"
        ? new InvalidParamsError("sessionId and text are required")
        : null;
    },
    handle: async (params) => {
      const { sessionId, text } = params as { sessionId: string; text: string };
      return { result: await steer(sessionId, text) };
    },
  },
  cancelRun: {
    ...RPC_TRACE.cancelRun,
    validate: accept,
    handle: async (params) => {
      const { sessionId } = params as { sessionId: string };
      return { result: await cancelRun(sessionId) };
    },
  },
  getSubagentSession: {
    ...RPC_TRACE.getSubagentSession,
    validate: accept,
    handle: async (params) => {
      const { parentSessionId, toolCallId } = params as {
        parentSessionId: string;
        toolCallId: string;
      };
      return {
        result: await getSubagentSessionForToolCall(parentSessionId, toolCallId),
      };
    },
  },
  getSessionStatus: {
    ...RPC_TRACE.getSessionStatus,
    validate: accept,
    handle: async (params) => {
      const { sessionId, parentSessionId } = params as {
        sessionId: string;
        parentSessionId?: string;
      };
      return { result: await getSessionStatus(sessionId, parentSessionId) };
    },
  },
  getSessionModel: {
    ...RPC_TRACE.getSessionModel,
    validate: accept,
    handle: async (params) => {
      const { sessionId, project } = params as {
        sessionId: string;
        project?: string;
      };
      return { result: { model: await getSessionModel(sessionId, project) } };
    },
  },
  getSessionThinkingLevel: {
    ...RPC_TRACE.getSessionThinkingLevel,
    validate: accept,
    handle: async (params) => {
      const { sessionId, project } = params as {
        sessionId: string;
        project?: string;
      };
      return {
        result: { thinking: await getSessionThinkingLevel(sessionId, project) },
      };
    },
  },
  getSessionSkills: {
    ...RPC_TRACE.getSessionSkills,
    validate: accept,
    handle: async (params) => {
      const { sessionId } = params as { sessionId: string };
      return { result: { skills: getSessionSkills(sessionId) } };
    },
  },
  getSessionPrompts: {
    ...RPC_TRACE.getSessionPrompts,
    validate: accept,
    handle: async (params) => {
      const { sessionId } = params as { sessionId: string };
      return { result: { prompts: getSessionPrompts(sessionId) } };
    },
  },
  resolvePrompt: {
    ...RPC_TRACE.resolvePrompt,
    validate: accept,
    handle: async (params) => {
      const { sessionId, promptName, values } = params as {
        sessionId: string;
        promptName: string;
        values: Record<string, string>;
      };
      return { result: resolvePrompt(sessionId, promptName, values) };
    },
  },
};
