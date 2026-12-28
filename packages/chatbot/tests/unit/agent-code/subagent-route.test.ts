import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { RpcErrorCode } from "coding-agent/protocol";
import { rpcErrorReply, rpcResult } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("server-only", () => ({}));

const hoisted = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    (handler: (user: { id: string }, req: Request, ctx: unknown) => Promise<Response>) =>
    (req: Request, ctx?: unknown) =>
      handler({ id: hoisted.userId }, req, ctx),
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

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { createSession } from "@/lib/features/code/session-store";
import { user as userTable } from "@/lib/infrastructure/db/schema";
import { GET as subagentGet } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/subagent/route";

/**
 * The worker is substituted at its HTTP seam (ADR 0013): MSW answers
 * `POST <worker>/rpc`, the route, the `WorkerClient` and the session store run
 * for real on an in-memory PGlite database.
 */
const worker = setupWorkerHarness();

const OWNER_A = "00000000-0000-0000-0000-00000000a001";
const OWNER_B = "00000000-0000-0000-0000-00000000b002";

let scenario: WorkerScenario;

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

function lookupRequest(parentSessionId: string, toolCallId?: string) {
  const query = toolCallId === undefined ? "" : `?toolCallId=${encodeURIComponent(toolCallId)}`;
  return new Request(
    `http://test/api/agent/code/sessions/${parentSessionId}/subagent${query}`,
  );
}

describe("GET /api/agent/code/sessions/[sessionId]/subagent", () => {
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

    const res = await subagentGet(lookupRequest(parent.sessionId, "tc-1"), {
      params: Promise.resolve({ sessionId: parent.sessionId }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subSessionId: "sub-1" });
    expect(calls("getSubagentSession")[0]!.params).toEqual({
      parentSessionId: parent.sessionId,
      toolCallId: "tc-1",
    });
  });

  it("rejects a parent that belongs to another user before calling the worker", async () => {
    hoisted.userId = OWNER_A;
    const foreignParent = await createSession({ userId: OWNER_B, project: "alpha" });

    const res = await subagentGet(lookupRequest(foreignParent.sessionId, "tc-1"), {
      params: Promise.resolve({ sessionId: foreignParent.sessionId }),
    });

    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Session not found");
    expect(calls("getSubagentSession")).toHaveLength(0);
  });

  it("rejects a parent with no DB row at all", async () => {
    hoisted.userId = OWNER_A;

    const res = await subagentGet(lookupRequest("no-such-parent", "tc-1"), {
      params: Promise.resolve({ sessionId: "no-such-parent" }),
    });

    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Session not found");
    expect(calls("getSubagentSession")).toHaveLength(0);
  });

  it("answers 400 when toolCallId is missing", async () => {
    hoisted.userId = OWNER_A;
    const parent = await createSession({ userId: OWNER_A, project: "alpha" });

    const res = await subagentGet(lookupRequest(parent.sessionId), {
      params: Promise.resolve({ sessionId: parent.sessionId }),
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("toolCallId is required");
    expect(calls("getSubagentSession")).toHaveLength(0);
  });

  it("maps a worker not-found lookup to 404 so the link renders nothing", async () => {
    hoisted.userId = OWNER_A;
    const parent = await createSession({ userId: OWNER_A, project: "alpha" });
    scenario = worker.use({
      responders: {
        getSubagentSession: () =>
          rpcErrorReply(
            RpcErrorCode.SESSION_NOT_FOUND,
            "Subagent session not found for tool call",
          ),
      },
    });

    const res = await subagentGet(lookupRequest(parent.sessionId, "unknown-tool-call"), {
      params: Promise.resolve({ sessionId: parent.sessionId }),
    });

    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Subagent session not found for tool call");
  });
});
