import { describe, it, expect, vi, beforeEach } from "vitest";
import { createCancelTracker, loggedFrames, rpcErrorReply, rpcStream } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("@/lib/features/auth/auth-config", () => ({
  auth: async () => ({ user: { id: "user-1" } }),
}));

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  FileTraceSink: class {
    async open() {}
    async close() {}
  },
  runWithTraceContext: <T>(_ctx: unknown, fn: () => Promise<T>) => fn(),
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

vi.mock("config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("config")>();
  return {
    ...actual,
    config: {
      codingAgentEnabled: () => true,
      codingAgentWorkerUrl: () => "http://worker.test",
      modelGatewayUrl: () => "http://127.0.0.1:4001",
      modelGatewayApiKey: () => "test-gateway-key",
    },
    optional: <T>(fn: () => T) => fn(),
  };
});

// The catalog is not downloaded over the network in this test: Mock Gateway fixture.
vi.mock("@/lib/infrastructure/ai/catalog", async () => {
  const { TEST_MODELS } = await import("@/tests/mocks/gateway/catalog");
  return {
    fetchPublicModelCatalog: async () => TEST_MODELS,
    warmModelCatalog: async () => {},
    getModelCatalogSnapshot: () => TEST_MODELS,
  };
});

const state = {
  savedLabel: null as string | null,
  deleteCalls: [] as Array<{ userId: string; sessionId: string }>,
  sendFails: false,
};

vi.mock("@/lib/features/code/session-store", () => ({
  createSession: vi.fn(async () => ({
    sessionId: "s1",
    userId: "user-1",
    project: "p",
    modelId: "Deepseek v4.1 Flash",
    label: null,
    updatedAt: new Date(),
  })),
  updateSessionLabel: vi.fn(async (input: { label: string }) => {
    state.savedLabel = input.label;
  }),
  deleteSession: vi.fn(async (input: { userId: string; sessionId: string }) => {
    state.deleteCalls.push(input);
  }),
  getSession: vi.fn(),
}));

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { createCodingAgentSession } from "@/lib/features/code/actions";

/**
 * The worker is substituted at its HTTP seam (ADR 0016): MSW answers
 * `POST <worker>/rpc` and the action, the `WorkerClient` and the session store
 * run for real.
 *
 * The initial turn is detached — the action cancels the run stream so it can
 * return at once while the turn keeps running in the worker. The scenario's
 * `cancelTracker` is how that closure is observed from outside the package;
 * the fake stream is paced so the reply is still open when the action walks
 * away.
 */
const worker = setupWorkerHarness();

let scenario: WorkerScenario;
let cancelTracker: ReturnType<typeof createCancelTracker>;

beforeEach(() => {
  state.savedLabel = null;
  state.deleteCalls = [];
  state.sendFails = false;
  cancelTracker = createCancelTracker();
  scenario = worker.use({
    responders: {
      sendPrompt: () =>
        state.sendFails
          ? rpcErrorReply(-32603, "Worker unreachable")
          : rpcStream(
              loggedFrames([{ type: "RUN_STARTED" }], { delayMs: 60_000 }),
              { onCancel: cancelTracker.onCancel },
            ),
    },
  });
});

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

describe("createCodingAgentSession", () => {
  it("creates the row and starts the detached run with the initial prompt", async () => {
    const result = await createCodingAgentSession(
      "p",
      "canProduceReasoning",
      "# Task\n\nRefactor this.",
    );

    expect(result.sessionId).toBe("s1");

    const init = calls("initializeSession")[0]!.params as {
      sessionId: string;
      project: string;
      modelId?: string;
      _traceRunId?: string;
    };
    expect(init.sessionId).toBe("s1");
    expect(init.project).toBe("p");
    // Single Gateway provider: Pi's id is the catalog id, verbatim.
    expect(init.modelId).toBe("canProduceReasoning");
    expect(init._traceRunId).toBeTruthy();

    const send = calls("sendPrompt")[0]!.params as {
      sessionId: string;
      prompt: string;
      modelId?: string;
      thinkingLevel?: string;
      _traceRunId?: string;
    };
    expect(send.sessionId).toBe("s1");
    expect(send.prompt).toBe("# Task\n\nRefactor this.");
    expect(send.modelId).toBe("canProduceReasoning");
    expect(send.thinkingLevel).toBe("medium");
    expect(send._traceRunId).toBe(init._traceRunId);

    // The request's stream is cancelled so the action returns immediately,
    // but the worker turn keeps running (detached); events stay in its log.
    await cancelTracker.whenCancelled;
    expect(cancelTracker.cancelled).toBe(true);
  });

  it("labels the session with the first line of the prompt", async () => {
    await createCodingAgentSession("p", "basicChat", "Fix the bug\n\nDetails here.");
    expect(state.savedLabel).toBe("Fix the bug");
  });

  it("skips the worker entirely when no initial prompt is given", async () => {
    const result = await createCodingAgentSession("p");
    expect(result.sessionId).toBe("s1");
    expect(calls("initializeSession")).toHaveLength(0);
    expect(calls("sendPrompt")).toHaveLength(0);
    expect(state.savedLabel).toBeNull();
  });

  it("deletes the session row when startInitialRun fails and rethrows", async () => {
    state.sendFails = true;

    await expect(
      createCodingAgentSession("p", "basicChat", "# Fail"),
    ).rejects.toThrow("Worker unreachable");

    expect(state.deleteCalls).toEqual([{ userId: "user-1", sessionId: "s1" }]);
  });
});
