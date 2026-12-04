import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { rpcResult } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("server-only", () => ({}));

const hoisted = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/features/auth/auth-config", () => ({
  auth: async () => ({ user: { id: hoisted.userId } }),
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
      ...actual.config,
      codingAgentEnabled: () => true,
      codingAgentWorkerUrl: () => "http://worker.test",
    },
    optional: <T>(fn: () => T) => fn(),
  };
});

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
import { createSession } from "@/lib/features/code/session-store";
import { user as userTable } from "@/lib/infrastructure/db/schema";
import { getSubagentSessionAction } from "@/lib/features/code/actions";

/**
 * The worker is substituted at its HTTP seam (ADR 0013): MSW answers
 * `POST <worker>/rpc` and the action, the `WorkerClient` and the session store
 * run for real on an in-memory PGlite database.
 */
const worker = setupWorkerHarness();

const OWNER_A = "00000000-0000-0000-0000-00000000a001";
const OWNER_B = "00000000-0000-0000-0000-00000000b002";

let scenario: WorkerScenario;

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

describe("getSubagentSessionAction", () => {
  let db: Awaited<ReturnType<typeof setupTestDb>>;
  beforeAll(async () => {
    db = await setupTestDb();
    await db.insert(userTable).values([
      { id: OWNER_A, email: "owner-a@example.com" },
      { id: OWNER_B, email: "owner-b@example.com" },
    ]);
  });

  beforeEach(() => {
    scenario = worker.use({
      responders: {
        getSubagentSession: () => rpcResult({ subSessionId: "sub-1" }),
      },
    });
  });

  it("resolves the toolCallId of a parent the caller owns", async () => {
    hoisted.userId = OWNER_A;
    const parent = await createSession({ userId: OWNER_A, project: "alpha" });

    const result = await getSubagentSessionAction({
      parentSessionId: parent.sessionId,
      toolCallId: "tc-1",
    });

    expect(result).toEqual({ subSessionId: "sub-1" });
    expect(calls("getSubagentSession")[0]!.params).toEqual({
      parentSessionId: parent.sessionId,
      toolCallId: "tc-1",
    });
  });

  it("rejects a parent that belongs to another user", async () => {
    // USER_B owns the parent; USER_A asks for its tool call. Fails closed
    // before any worker call: knowing both ids is not ownership.
    hoisted.userId = OWNER_A;
    const foreignParent = await createSession({ userId: OWNER_B, project: "alpha" });

    const result = await getSubagentSessionAction({
      parentSessionId: foreignParent.sessionId,
      toolCallId: "tc-1",
    });

    expect(result).toEqual({ error: "Session not found" });
    expect(calls("getSubagentSession")).toHaveLength(0);
  });

  it("rejects a parent with no DB row at all", async () => {
    hoisted.userId = OWNER_A;

    const result = await getSubagentSessionAction({
      parentSessionId: "no-such-parent",
      toolCallId: "tc-1",
    });

    expect(result).toEqual({ error: "Session not found" });
    expect(calls("getSubagentSession")).toHaveLength(0);
  });
});
