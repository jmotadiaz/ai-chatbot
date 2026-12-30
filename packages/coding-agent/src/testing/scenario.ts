/**
 * Per-instance Worker scenarios and the named protocol-contract fixtures.
 *
 * Two layers, deliberately separate:
 *
 * 1. `createWorkerScenario` is a stateful **double**: one responder per RPC
 *    method, one recorded request list, no global queue, no implicit reset.
 *    Consumers (the Chatbot's unit tests) register it per test and audit
 *    `calls`/`requests` afterwards.
 * 2. `WORKER_SCENARIOS` declares the **protocol contract** scenarios once, as
 *    data: the request the client sends and the answer the wire guarantees.
 *    The provider's conformance suite realizes each one against the real
 *    transport (`tests/unit/conformance/`), and any consumer can render the
 *    same scenario through MSW. Adding a scenario forces both to be updated,
 *    because the realization table is exhaustive over the name union.
 *
 * Neither layer knows about a transport, a test runner or a listening socket.
 */

import {
  RpcErrorCode,
  emptyPendingQueues,
  type CommentThread,
  type TurnChangedFile,
} from "../protocol";
import { QUEUE_OCCUPIED_MESSAGE } from "../session/pending-queues";
import { COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE } from "../session/comment-threads";
import {
  RPC_PATH,
  happyRunWithToolsFrames,
  jsonHeaders,
  renderReply,
  replayFrames,
} from "./fixtures";
import type {
  ParsedWorkerRequest,
  WorkerRpcCall,
  WorkerScenarioDispatch,
  WorkerScenarioReply,
  WorkerScenarioRequest,
  WorkerScenarioResponder,
  WorkerScenarioResult,
} from "./types";

// ---------------------------------------------------------------------------
// Default worker surface (what a healthy worker answers)
// ---------------------------------------------------------------------------

export const DEFAULT_SESSION_ID = "fixture-session";

export const DEFAULT_MODELS = [
  { providerId: "model-gateway", modelId: "basicChat", label: "basicChat", levels: [] },
  {
    providerId: "model-gateway",
    modelId: "canProduceReasoning",
    label: "canProduceReasoning",
    levels: ["off", "medium", "high"],
  },
];

export const DEFAULT_SNAPSHOT = {
  messages: [],
  cursor: null,
  running: false,
  pending: emptyPendingQueues(),
  turnFiles: {} as Record<string, TurnChangedFile[]>,
  commentThreads: [] as CommentThread[],
  activeTurnThreadIds: [] as string[],
};

export const DEFAULT_MODEL = { providerId: "model-gateway", modelId: "basicChat" };

export const DEFAULT_THINKING = { level: "medium", levels: ["off", "medium", "high"] };

export const DEFAULT_SKILLS = [{ name: "tdd", description: "Test-driven development" }];

export const DEFAULT_PROMPTS = [{ name: "plan", description: "Create plan" }];

function sessionIdOf(params: unknown, fallback = DEFAULT_SESSION_ID): string {
  const sessionId = (params as { sessionId?: unknown } | undefined)?.sessionId;
  return typeof sessionId === "string" ? sessionId : fallback;
}

function textOf(params: unknown): string {
  const text = (params as { text?: unknown } | undefined)?.text;
  return typeof text === "string" ? text : "";
}

/**
 * The responders of a healthy, fully-implemented worker: every RPC method the
 * protocol declares, answering shapes that satisfy the official client's return
 * types. Consumers override the ones their test is about.
 */
export function defaultWorkerResponders(): Record<string, WorkerScenarioResponder> {
  return {
    initializeSession: (params) =>
      ({ kind: "result", result: { sessionId: sessionIdOf(params) } }),
    getAvailableModels: () => ({ kind: "result", result: { models: DEFAULT_MODELS } }),
    getSessionMessages: () => ({ kind: "result", result: { messages: [] } }),
    getSessionSnapshot: () => ({ kind: "result", result: DEFAULT_SNAPSHOT }),
    getSessionModel: () => ({ kind: "result", result: { model: DEFAULT_MODEL } }),
    getSessionThinkingLevel: () => ({ kind: "result", result: { thinking: DEFAULT_THINKING } }),
    getSessionSkills: () => ({ kind: "result", result: { skills: DEFAULT_SKILLS } }),
    getSessionPrompts: () => ({ kind: "result", result: { prompts: DEFAULT_PROMPTS } }),
    resolvePrompt: () => ({ kind: "result", result: { text: "" } }),
    getSessionStatus: () => ({ kind: "result", result: { running: false } }),
    setCommentThreadResolved: (params) => {
      const p = (params ?? {}) as { threadId?: unknown; resolved?: unknown };
      return {
        kind: "result",
        result: {
          threadId: typeof p.threadId === "string" ? p.threadId : "",
          resolved: typeof p.resolved === "boolean" ? p.resolved : false,
        },
      };
    },
    getSubagentSession: () => ({ kind: "result", result: { subSessionId: "fixture-sub-session" } }),
    disposeSession: () => ({ kind: "result", result: null }),
    sendPrompt: () => ({
      kind: "stream",
      frames: happyRunWithToolsFrames({ threadId: DEFAULT_SESSION_ID }),
    }),
    connectToSession: (_params, request) => {
      const cursorSeq = (request.rpc?.params as { afterSeq?: unknown } | undefined)?.afterSeq;
      const epoch = (request.rpc?.params as { epoch?: unknown } | undefined)?.epoch;
      return {
        kind: "stream",
        frames: replayFrames({
          threadId: sessionIdOf(request.rpc?.params),
          cursorSeq: typeof cursorSeq === "number" ? cursorSeq : 0,
          ...(typeof epoch === "string" ? { epoch } : {}),
        }),
      };
    },
    cancelRun: () => ({
      kind: "result",
      result: { cancelled: true, cleared: emptyPendingQueues() },
    }),
    followUp: (params) => ({
      kind: "result",
      result: { queued: true, pending: { steering: [], followUp: [textOf(params)] } },
    }),
    clearQueue: () => ({
      kind: "result",
      result: { cleared: emptyPendingQueues(), pending: emptyPendingQueues() },
    }),
    steer: (params) => ({
      kind: "result",
      result: {
        steered: true,
        cleared: emptyPendingQueues(),
        pending: { steering: [textOf(params)], followUp: [] },
      },
    }),
  };
}

// ---------------------------------------------------------------------------
// The scenario instance
// ---------------------------------------------------------------------------

export interface WorkerScenarioConfig {
  /**
   * Responder per RPC method. Anything not overridden keeps the healthy
   * worker's default (`defaultWorkerResponders`).
   */
  responders?: Record<string, WorkerScenarioResponder>;
  /** Route the dispatcher serves. Defaults to `/rpc`, the worker's only route. */
  rpcPath?: string;
}

export interface WorkerScenario {
  /** Requests observed by THIS instance, oldest first. Live array. */
  requests: ParsedWorkerRequest[];
  /** Parsed projection of `requests` (`method`, `params`, `id`). Live array. */
  calls: WorkerRpcCall[];
  /** Clears the recorded requests of this instance only. */
  reset(): void;
  /** Pure dispatcher used by the MSW handlers and, later, the scenario server. */
  handle: WorkerScenarioDispatch;
}

function parseRpc(body: string): { rpc: ParsedWorkerRequest["rpc"]; id: number | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { rpc: null, id: null };
  }
  if (typeof parsed !== "object" || parsed === null) return { rpc: null, id: null };
  const { method, params, id } = parsed as {
    method?: unknown;
    params?: unknown;
    id?: unknown;
  };
  // A body without a method or a numeric id is not a JSON-RPC request this
  // toolkit models (the real worker does not validate either, but every client
  // of the seam sends both).
  if (typeof method !== "string" || typeof id !== "number") {
    return { rpc: null, id: null };
  }
  return { rpc: { jsonrpc: "2.0", method, params: params ?? {}, id }, id };
}

function jsonText(status: number, body: string): WorkerScenarioResult {
  return { kind: "text", status, headers: jsonHeaders(), body };
}

/**
 * Creates a worker scenario. The transport adapter is `createWorkerHandlers`
 * (`./msw`) for a test and the standalone server (ticket 07) for E2E; both wrap
 * this same `handle`, so their answers are the same bytes for the same request.
 */
export function createWorkerScenario(config: WorkerScenarioConfig = {}): WorkerScenario {
  const responders: Record<string, WorkerScenarioResponder> = {
    ...defaultWorkerResponders(),
    ...config.responders,
  };
  const rpcPath = config.rpcPath ?? RPC_PATH;

  const recorded: ParsedWorkerRequest[] = [];
  const calls: WorkerRpcCall[] = [];

  const dispatch = async (
    request: WorkerScenarioRequest,
  ): Promise<WorkerScenarioResult> => {
    // The worker serves exactly one route: anything else is a plain 404 from
    // the Node transport, never a JSON-RPC envelope. The match is by suffix
    // because a consumer may mount the worker behind a prefix (a consumer that
    // proxies the worker through its own origin still points at a path ending
    // in `/rpc`).
    if (request.method !== "POST" || !request.path.endsWith(rpcPath)) {
      return jsonText(404, "Not found");
    }

    const { rpc, id } = parseRpc(request.body);
    if (!rpc) {
      return renderReply(null, {
        kind: "error",
        code: RpcErrorCode.PARSE_ERROR,
        message: "Parse error: body is not valid JSON",
      });
    }

    const parsedRequest: ParsedWorkerRequest = { ...request, rpc, id };
    recorded.push(parsedRequest);
    calls.push({ method: rpc.method, params: rpc.params, id });

    const responder = responders[rpc.method];
    if (!responder) {
      return renderReply(id, {
        kind: "error",
        code: RpcErrorCode.METHOD_NOT_FOUND,
        message: `Method not found: ${rpc.method}`,
      });
    }

    try {
      const reply = await responder(rpc.params, parsedRequest);
      return renderReply(id, reply);
    } catch (err) {
      // A responder that throws is a scenario bug, not a wire condition: it
      // answers the internal error the transport would produce, so the failure
      // is visible instead of a rejected request.
      return renderReply(id, {
        kind: "error",
        code: RpcErrorCode.INTERNAL_ERROR,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handle: WorkerScenarioDispatch = dispatch;

  return {
    requests: recorded,
    calls,
    reset: () => {
      recorded.length = 0;
      calls.length = 0;
    },
    handle,
  };
}

// ---------------------------------------------------------------------------
// Named protocol-contract scenarios
// ---------------------------------------------------------------------------

/**
 * The scenarios the provider's conformance suite runs against the real
 * transport. They are the failures that used to be invisible: a `200` carrying
 * a JSON-RPC error, a destroyed socket instead of a `409`, and an error body
 * returned as if it were a stream.
 */
export type WorkerScenarioName =
  | "happy-run-with-tools"
  | "queue-conflict"
  | "epoch-mismatch"
  | "session-not-found"
  | "message-edit-rejected"
  | "comment-thread-resolved"
  | "comment-thread-resolve-conflict";

export interface WorkerScenarioFixture {
  readonly name: WorkerScenarioName;
  /** One sentence: what the wire guarantees. */
  readonly description: string;
  /** The RPC the client issues. */
  readonly request: {
    readonly method: string;
    readonly params: Record<string, unknown>;
  };
  /** The answer the wire guarantees, transport-neutral. */
  readonly answer: WorkerScenarioReply;
}

const SCENARIO_THREAD_ID = "fixture-session";
const SCENARIO_RUN_ID = "fixture-run";

const FIXTURES: Record<WorkerScenarioName, WorkerScenarioFixture> = {
  "happy-run-with-tools": {
    name: "happy-run-with-tools",
    description:
      "A healthy sendPrompt answers 200 with an application/x-ndjson stream: one logged AG-UI event per line, RUN_STARTED first, a tool result in between, a terminal last.",
    request: {
      method: "sendPrompt",
      params: {
        sessionId: SCENARIO_THREAD_ID,
        prompt: "list the files",
        runId: SCENARIO_RUN_ID,
      },
    },
    answer: {
      kind: "stream",
      frames: happyRunWithToolsFrames({
        threadId: SCENARIO_THREAD_ID,
        runId: SCENARIO_RUN_ID,
      }),
    },
  },
  "queue-conflict": {
    name: "queue-conflict",
    description:
      "A second queued message while one is armed is a pre-stream 409 carrying the worker's own code and message — never a 200.",
    request: {
      method: "followUp",
      params: { sessionId: "busy-session", text: "second instruction" },
    },
    answer: {
      kind: "error",
      code: RpcErrorCode.QUEUE_CONFLICT,
      message: QUEUE_OCCUPIED_MESSAGE,
    },
  },
  "epoch-mismatch": {
    name: "epoch-mismatch",
    description:
      "A reconnect from a cursor of another log epoch is a pre-stream 409 (`Cursor epoch mismatch`) on an intact socket, so the client resets its cursor instead of reading a truncated body.",
    request: {
      method: "connectToSession",
      params: { sessionId: "restarted-session", epoch: "stale-epoch", afterSeq: 7 },
    },
    answer: {
      kind: "error",
      code: RpcErrorCode.CURSOR_EPOCH_MISMATCH,
      message: "Cursor epoch mismatch",
    },
  },
  "session-not-found": {
    name: "session-not-found",
    description:
      "A prompt for a session the worker does not know is a 404 with code 404 and the message `Session not found`.",
    request: {
      method: "sendPrompt",
      params: { sessionId: "missing-session", prompt: "hello" },
    },
    answer: {
      kind: "error",
      code: RpcErrorCode.SESSION_NOT_FOUND,
      message: "Session not found",
    },
  },
  "message-edit-rejected": {
    name: "message-edit-rejected",
    description:
      "A Message Edit while a turn is running is rejected before the stream exists: 409 with the worker's own message, not a stream that never starts.",
    request: {
      method: "sendPrompt",
      params: {
        sessionId: "running-session",
        prompt: "edited second question",
        branchFromMessageId: "u2",
      },
    },
    answer: {
      kind: "error",
      code: RpcErrorCode.QUEUE_CONFLICT,
      message: "Cannot edit a message while the agent is running",
    },
  },
  "comment-thread-resolved": {
    name: "comment-thread-resolved",
    description:
      "Resolving a comment thread persists the resolution and answers the same { threadId, resolved } over JSON, without opening a Turn.",
    request: {
      method: "setCommentThreadResolved",
      params: {
        sessionId: "comment-thread-session",
        project: "p",
        threadId: "t_comment_1",
        resolved: true,
      },
    },
    answer: {
      kind: "result",
      result: { threadId: "t_comment_1", resolved: true },
    },
  },
  "comment-thread-resolve-conflict": {
    name: "comment-thread-resolve-conflict",
    description:
      "Resolving or reopening a comment thread while a Turn is running is a pre-stream 409 with the worker's own code and message.",
    request: {
      method: "setCommentThreadResolved",
      params: {
        sessionId: "comment-thread-running-session",
        project: "p",
        threadId: "t_comment_1",
        resolved: true,
      },
    },
    answer: {
      kind: "error",
      code: RpcErrorCode.QUEUE_CONFLICT,
      message: COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE,
    },
  },
};

/** The named contract scenarios, keyed by name. */
export const WORKER_SCENARIOS: Readonly<Record<WorkerScenarioName, WorkerScenarioFixture>> =
  FIXTURES;

export const WORKER_SCENARIO_NAMES = Object.keys(
  WORKER_SCENARIOS,
) as WorkerScenarioName[];

export function workerScenarioFixture(name: WorkerScenarioName): WorkerScenarioFixture {
  return WORKER_SCENARIOS[name];
}

/**
 * A scenario instance that answers the names of the RPCs a consumer sends with
 * the answer of one named contract fixture (matched by method, so the recorded
 * params of the real request are still the ones the consumer wrote).
 */
export function createWorkerScenarioFromFixture(
  fixture: WorkerScenarioFixture,
): WorkerScenario {
  return createWorkerScenario({
    responders: { [fixture.request.method]: () => fixture.answer },
  });
}

