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
 *   dragging this module's workspace (and its `node:*` graph) into the client
 *   bundle; `../rpc-trace` is dependency-free, so it can own that declaration
 *   and both halves read it.
 * - **The table is built for one `CodingAgentWorkspace`** (ADR 0017): the
 *   composition root creates the table from its boot-time instance and the
 *   dispatcher receives it explicitly. Method names and payloads are unchanged.
 * - **`-32700` and `-32601` are not entries.** An unparseable body and a method
 *   this worker does not serve name no method at all, so they stay framing
 *   failures of the dispatcher.
 *
 * `validate` returns a typed `RpcError` or `null`; `null` means the handler's
 * own typed throws are the validation (e.g. `SessionNotFoundError` from a
 * session lookup). Both routes end in the same code→status mapping
 * (`rpcErrorHttpStatus`), so a failure can never answer `200`.
 */
import {
  InvalidParamsError,
  type RpcError,
  type RpcMethod,
  type SendPromptParams,
  type SetCommentThreadResolvedParams,
} from "../protocol";
export type { SendPromptParams };
import { RPC_TRACE, type RpcTraceSpec } from "../rpc-trace";
import type { ThinkingLevel } from "../runtime/gateway-catalog";
import type { SnapshotMessage } from "../session/turn-collector";
import type { CodingAgentWorkspace } from "../workspace/coding-agent-workspace";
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

/* ------------------------------------------------------------------------- *
 * Params: declared once per method
 * ------------------------------------------------------------------------- */

/**
 * The single narrowing from the wire's `unknown` to a method's declared params.
 *
 * `validate` and `handle` both read the same declaration through it, so a field
 * is typed once — the double coercion this replaced declared `afterSeq`,
 * `sessionId` and friends twice, once per half, and let the two drift.
 *
 * The declaration describes the wire *after* validation, not the value that
 * arrives: a validator still tests the fields it must, because the caller sends
 * whatever it likes.
 */
function asParams<T>(params: unknown): T {
  return params as T;
}

/**
 * The `{sessionId, project?, parentSessionId?}` clump the session lookups share:
 * one declaration for all of them, each handler passing only the fields its own
 * facade function takes.
 */
interface SessionLookupParams {
  sessionId: string;
  project?: string;
  parentSessionId?: string;
}

/** The bare session id, shared by the methods that only need to name a session. */
interface SessionIdParams {
  sessionId: string;
}

interface InitializeSessionParams {
  userId: string;
  sessionId?: string;
  project: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
}

type WorkerSendPromptParams = SendPromptParams<
  SnapshotMessage,
  ThinkingLevel
>;

interface ConnectToSessionParams {
  sessionId: string;
  afterSeq: number;
  epoch: string;
  parentSessionId?: string;
}

/** The queue operations' clump: text, plus the turn config they must reject. */
interface QueueParams {
  sessionId: string;
  text: string;
  /** Declared only so the guard can reject it — queue ops never carry turn config. */
  modelId?: unknown;
  /** Same as `modelId`. */
  thinkingLevel?: unknown;
}

interface SubagentSessionParams {
  parentSessionId: string;
  toolCallId: string;
}

interface ResolvePromptParams {
  sessionId: string;
  promptName: string;
  values: Record<string, string>;
}

/**
 * Bind the declarative table to one workspace instance. The dispatcher gets
 * the result, so no handler reads module-level state (ADR 0017).
 */
export function createRpcMethods(
  workspace: CodingAgentWorkspace,
): Record<RpcMethod, RpcMethodSpec> {
  return {
    initializeSession: {
      ...RPC_TRACE.initializeSession,
      validate: accept,
      handle: async (params) => {
        const result = await workspace.getOrCreateSession(
          asParams<InitializeSessionParams>(params),
        );
        // The worker's own trace writer switches to the new session from here on.
        setTraceSessionId(result?.sessionId);
        return { result };
      },
    },
    sendPrompt: {
      ...RPC_TRACE.sendPrompt,
      validate: (params) => {
        const { branchFromMessageId, comments } =
          asParams<WorkerSendPromptParams>(params);
        if (
          branchFromMessageId !== undefined &&
          typeof branchFromMessageId !== "string"
        ) {
          return new InvalidParamsError(
            "sendPrompt branchFromMessageId must be a string",
          );
        }
        if (comments !== undefined && !Array.isArray(comments)) {
          return new InvalidParamsError("sendPrompt comments must be an array");
        }
        return null;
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
          comments,
        } = asParams<WorkerSendPromptParams>(params);
        return {
          stream: await workspace.sendPrompt(sessionId, prompt, messages, _traceRunId, {
            modelId,
            thinkingLevel,
            branchFromMessageId,
            comments,
          }),
        };
      },
    },
    getAvailableModels: {
      ...RPC_TRACE.getAvailableModels,
      validate: accept,
      handle: async () => ({ result: { models: await workspace.getAvailableModels() } }),
    },
    getSessionMessages: {
      ...RPC_TRACE.getSessionMessages,
      validate: accept,
      handle: async (params) => {
        const { sessionId, project, parentSessionId } =
          asParams<SessionLookupParams>(params);
        return {
          result: {
            messages: await workspace.getSessionMessages(sessionId, project, parentSessionId),
          },
        };
      },
    },
    getSessionSnapshot: {
      ...RPC_TRACE.getSessionSnapshot,
      validate: accept,
      handle: async (params) => {
        const { sessionId, project, parentSessionId } =
          asParams<SessionLookupParams>(params);
        return {
          result: await workspace.getSessionSnapshot(sessionId, project, parentSessionId),
        };
      },
    },
    disposeSession: {
      ...RPC_TRACE.disposeSession,
      validate: accept,
      handle: async (params) => {
        const { sessionId } = asParams<SessionIdParams>(params);
        await workspace.disposeSession(sessionId);
        return { result: null };
      },
    },
    connectToSession: {
      ...RPC_TRACE.connectToSession,
      validate: (params) => {
        const { afterSeq, epoch } = asParams<ConnectToSessionParams>(params);
        return typeof afterSeq !== "number" || typeof epoch !== "string"
          ? new InvalidParamsError("afterSeq and epoch are required")
          : null;
      },
      handle: async (params) => {
        // `validate` above guarantees the cursor is present and well typed.
        const { sessionId, afterSeq, epoch, parentSessionId } =
          asParams<ConnectToSessionParams>(params);
        return {
          stream: await workspace.connectToSession(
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
        const { sessionId, text, modelId, thinkingLevel } =
          asParams<QueueParams>(params);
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
        const { sessionId, text } = asParams<QueueParams>(params);
        return { result: await workspace.followUp(sessionId, text) };
      },
    },
    clearQueue: {
      ...RPC_TRACE.clearQueue,
      validate: (params) => {
        const { sessionId } = asParams<SessionIdParams>(params);
        return typeof sessionId !== "string"
          ? new InvalidParamsError("sessionId is required")
          : null;
      },
      handle: async (params) => {
        const { sessionId } = asParams<SessionIdParams>(params);
        return { result: await workspace.clearQueue(sessionId) };
      },
    },
    steer: {
      ...RPC_TRACE.steer,
      validate: (params) => {
        const { sessionId, text, modelId, thinkingLevel } =
          asParams<QueueParams>(params);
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
        const { sessionId, text } = asParams<QueueParams>(params);
        return { result: await workspace.steer(sessionId, text) };
      },
    },
    cancelRun: {
      ...RPC_TRACE.cancelRun,
      validate: accept,
      handle: async (params) => {
        const { sessionId } = asParams<SessionIdParams>(params);
        return { result: await workspace.cancelRun(sessionId) };
      },
    },
    getSubagentSession: {
      ...RPC_TRACE.getSubagentSession,
      validate: accept,
      handle: async (params) => {
        const { parentSessionId, toolCallId } =
          asParams<SubagentSessionParams>(params);
        return {
          result: await workspace.getSubagentSessionForToolCall(parentSessionId, toolCallId),
        };
      },
    },
    getSessionStatus: {
      ...RPC_TRACE.getSessionStatus,
      validate: accept,
      handle: async (params) => {
        const { sessionId, parentSessionId } = asParams<SessionLookupParams>(params);
        return { result: await workspace.getSessionStatus(sessionId, parentSessionId) };
      },
    },
    getSessionModel: {
      ...RPC_TRACE.getSessionModel,
      validate: accept,
      handle: async (params) => {
        const { sessionId, project } = asParams<SessionLookupParams>(params);
        return { result: { model: await workspace.getSessionModel(sessionId, project) } };
      },
    },
    getSessionThinkingLevel: {
      ...RPC_TRACE.getSessionThinkingLevel,
      validate: accept,
      handle: async (params) => {
        const { sessionId, project } = asParams<SessionLookupParams>(params);
        return {
          result: { thinking: await workspace.getSessionThinkingLevel(sessionId, project) },
        };
      },
    },
    getSessionSkills: {
      ...RPC_TRACE.getSessionSkills,
      validate: accept,
      handle: async (params) => {
        const { sessionId } = asParams<SessionIdParams>(params);
        return { result: { skills: workspace.getSessionSkills(sessionId) } };
      },
    },
    getSessionPrompts: {
      ...RPC_TRACE.getSessionPrompts,
      validate: accept,
      handle: async (params) => {
        const { sessionId } = asParams<SessionIdParams>(params);
        return { result: { prompts: workspace.getSessionPrompts(sessionId) } };
      },
    },
    resolvePrompt: {
      ...RPC_TRACE.resolvePrompt,
      validate: accept,
      handle: async (params) => {
        const { sessionId, promptName, values } =
          asParams<ResolvePromptParams>(params);
        return { result: workspace.resolvePrompt(sessionId, promptName, values) };
      },
    },
    setCommentThreadResolved: {
      ...RPC_TRACE.setCommentThreadResolved,
      validate: (params) => {
        const { sessionId, project, threadId, resolved } =
          asParams<SetCommentThreadResolvedParams>(params);
        if (typeof sessionId !== "string" || sessionId.length === 0) {
          return new InvalidParamsError(
            "setCommentThreadResolved sessionId must be a non-empty string",
          );
        }
        if (typeof threadId !== "string" || threadId.length === 0) {
          return new InvalidParamsError(
            "setCommentThreadResolved threadId must be a non-empty string",
          );
        }
        if (typeof resolved !== "boolean") {
          return new InvalidParamsError(
            "setCommentThreadResolved resolved must be a boolean",
          );
        }
        if (project !== undefined && typeof project !== "string") {
          return new InvalidParamsError(
            "setCommentThreadResolved project must be a string",
          );
        }
        return null;
      },
      handle: async (params) => {
        const { sessionId, project, threadId, resolved } =
          asParams<SetCommentThreadResolvedParams>(params);
        return {
          result: await workspace.setCommentThreadResolved(
            sessionId,
            threadId,
            resolved,
            project,
          ),
        };
      },
    },
  };
}
