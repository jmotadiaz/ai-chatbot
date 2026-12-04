import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createCancelTracker, loggedFrames, rpcErrorReply, rpcStream } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

const { USER_ID } = vi.hoisted(() => ({
  USER_ID: "00000000-0000-0000-0000-00000000a11c",
}));

vi.mock("@/lib/features/auth/auth-config", () => ({
  auth: async () => ({ user: { id: USER_ID } }),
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

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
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

const state = { sendFails: false };

let scenario: WorkerScenario;
let cancelTracker: ReturnType<typeof createCancelTracker>;
let db: Awaited<ReturnType<typeof setupTestDb>>;

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "initial-prompt@example.com" });
});

/** The row the action's real `updateSessionLabel` wrote, if any. */
async function savedLabel(): Promise<string | null | undefined> {
  const [row] = await db
    .select()
    .from(codingAgentSessions)
    .where(eq(codingAgentSessions.userId, USER_ID));
  return row?.label;
}

beforeEach(async () => {
  await db.delete(codingAgentSessions);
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

    expect(result.sessionId).toBeTruthy();
    const sessionId = result.sessionId;

    const init = calls("initializeSession")[0]!.params as {
      sessionId: string;
      project: string;
      modelId?: string;
      _traceRunId?: string;
    };
    expect(init.sessionId).toBe(sessionId);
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
    expect(send.sessionId).toBe(sessionId);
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
    expect(await savedLabel()).toBe("Fix the bug");
  });

  it("skips the worker entirely when no initial prompt is given", async () => {
    const result = await createCodingAgentSession("p");
    expect(result.sessionId).toBeTruthy();
    expect(calls("initializeSession")).toHaveLength(0);
    expect(calls("sendPrompt")).toHaveLength(0);
    expect(await savedLabel()).toBeNull();
  });

  it("deletes the session row when startInitialRun fails and rethrows", async () => {
    state.sendFails = true;

    await expect(
      createCodingAgentSession("p", "basicChat", "# Fail"),
    ).rejects.toThrow("Worker unreachable");

    const rows = await db
      .select()
      .from(codingAgentSessions)
      .where(eq(codingAgentSessions.userId, USER_ID));
    expect(rows).toEqual([]);
  });
});
