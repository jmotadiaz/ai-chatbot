import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { rpcResult } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

const { USER_ID } = vi.hoisted(() => ({ USER_ID: "00000000-0000-0000-0000-00000000a11c" }));

vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    <T>(handler: T) =>
    async (req: Request, ctx?: { params: Promise<Record<string, string>> }) =>
      (handler as never as (
        user: { id: string },
        req: Request,
        ctx: { params: Promise<Record<string, string>> },
      ) => Promise<Response>)(
        { id: USER_ID },
        req,
        ctx ?? { params: Promise.resolve({}) },
      ),
}));

const mockState: {
  rowModelId: string | null;
  workerModel: { providerId: string; modelId: string } | null;
} = {
  rowModelId: null,
  workerModel: null,
};

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/model/route";

/**
 * Both seams the route touches are answered in-process, each by its provider's
 * toolkit: the PUBLIC Model Gateway catalog through `setupGatewayHarness` and
 * the worker RPC through `setupWorkerHarness` (ADR 0016 — the worker double is
 * provider-owned and answers outside the package, so the route and the
 * `WorkerClient` run for real). The session store runs for real on an
 * in-memory PGlite database. Nothing listens on a port.
 */
const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;
let db: Awaited<ReturnType<typeof setupTestDb>>;

function makeRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/model");
}

function routeContext() {
  return { params: Promise.resolve({ sessionId: "s1" }) };
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "model-route@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  await gateway.use();
  mockState.rowModelId = "canSeeImages";
  mockState.workerModel = null;
  scenario = worker.use({
    responders: {
      getSessionModel: () => rpcResult({ model: mockState.workerModel }),
    },
  });
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: "s1",
    project: "p",
    modelId: mockState.rowModelId,
  });
});

function modelCall() {
  return scenario.calls.find((call) => call.method === "getSessionModel");
}

describe("GET /api/agent/code/sessions/[sessionId]/model", () => {
  it("returns the worker's model id when the catalog knows it", async () => {
    // Single Gateway provider: Pi's id is the catalog id, verbatim.
    mockState.workerModel = { providerId: "model-gateway", modelId: "basicChat" };

    const res = await GET(makeRequest() as never, routeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ modelId: "basicChat" });
    expect(modelCall()?.params).toEqual({
      sessionId: "s1",
      project: "p",
    });
  });

  it("falls back to the DB model when the worker has no session material", async () => {
    mockState.workerModel = null;

    const res = await GET(makeRequest() as never, routeContext());

    expect(await res.json()).toEqual({ modelId: "canSeeImages" });
  });

  it("falls back to the DB model when the worker model is not a known chat model", async () => {
    mockState.workerModel = { providerId: "other-provider", modelId: "mystery" };

    const res = await GET(makeRequest() as never, routeContext());

    expect(await res.json()).toEqual({ modelId: "canSeeImages" });
  });

  it("returns null when both the worker model and persisted DB model are retired from the catalog", async () => {
    mockState.workerModel = { providerId: "model-gateway", modelId: "Retired Worker Model" };
    mockState.rowModelId = "Qwen 3.8 Max";
    await db
      .update(codingAgentSessions)
      .set({ modelId: mockState.rowModelId })
      .where(eq(codingAgentSessions.sessionId, "s1"));

    const res = await GET(makeRequest() as never, routeContext());

    expect(await res.json()).toEqual({ modelId: null });
  });

  it("returns null when neither the worker nor the DB know a model", async () => {
    mockState.rowModelId = null;
    await db
      .update(codingAgentSessions)
      .set({ modelId: null })
      .where(eq(codingAgentSessions.sessionId, "s1"));

    const res = await GET(makeRequest() as never, routeContext());

    expect(await res.json()).toEqual({ modelId: null });
  });

  it("returns 404 when the session does not belong to the user", async () => {
    await db.delete(codingAgentSessions);

    const res = await GET(makeRequest() as never, routeContext());

    expect(res.status).toBe(404);
  });
});
