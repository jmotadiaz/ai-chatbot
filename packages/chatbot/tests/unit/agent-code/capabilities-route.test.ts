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
  workerThinking: { level: string; levels: string[] } | null;
  skills: { name: string; description: string }[];
  prompts: { name: string; description: string; source: string }[];
} = {
  rowModelId: null,
  workerModel: null,
  workerThinking: null,
  skills: [],
  prompts: [],
};

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/capabilities/route";

/**
 * The one recovery route (D3). Both seams it touches are answered in-process,
 * each by its provider's toolkit: the PUBLIC Model Gateway catalog through
 * `setupGatewayHarness` and the worker RPC through `setupWorkerHarness` (ADR
 * 0016). The session store runs for real on an in-memory PGlite database, and
 * the handler runs against the very same bridge readers the server render
 * uses, so the answer cannot drift from the seeded bootstrap.
 */
const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;
let db: Awaited<ReturnType<typeof setupTestDb>>;

function makeRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/capabilities");
}

function routeContext() {
  return { params: Promise.resolve({ sessionId: "s1" }) };
}

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "capabilities-route@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  await gateway.use();
  mockState.rowModelId = "canSeeImages";
  mockState.workerModel = null;
  mockState.workerThinking = null;
  mockState.skills = [{ name: "tdd", description: "Test-driven development" }];
  mockState.prompts = [{ name: "plan", description: "Create plan", source: "project" }];
  scenario = worker.use({
    responders: {
      initializeSession: () => rpcResult({ ok: true }),
      getSessionModel: () => rpcResult({ model: mockState.workerModel }),
      getSessionThinkingLevel: () => rpcResult({ thinking: mockState.workerThinking }),
      getSessionSkills: () => rpcResult({ skills: mockState.skills }),
      getSessionPrompts: () => rpcResult({ prompts: mockState.prompts }),
    },
  });
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: "s1",
    project: "p",
    modelId: mockState.rowModelId,
    label: "Session A",
  });
});

describe("GET /api/agent/code/sessions/[sessionId]/capabilities", () => {
  it("returns the session's metadata profile without the snapshot", async () => {
    mockState.workerModel = { providerId: "model-gateway", modelId: "basicChat" };
    mockState.workerThinking = { level: "high", levels: ["off", "high", "xhigh"] };

    const res = await GET(makeRequest() as never, routeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      model: { modelId: "basicChat" },
      thinking: { level: "high" },
      skills: [{ name: "tdd", description: "Test-driven development" }],
      prompts: [{ name: "plan", description: "Create plan", source: "project" }],
      promptSessions: [{ sessionId: "s1", label: "Session A" }],
    });
    // Skills and prompts require a materialized worker session: the route
    // initializes it, exactly like the per-datum routes it replaces. The two
    // readers may each initialize; the worker single-flights that (ticket 02).
    expect(calls("initializeSession").length).toBeGreaterThanOrEqual(1);
    expect(calls("initializeSession")[0]?.params).toEqual({
      userId: USER_ID,
      sessionId: "s1",
      project: "p",
    });
    expect(calls("getSessionModel")[0]?.params).toEqual({
      sessionId: "s1",
      project: "p",
    });
  });

  it("uses the same bridge readers as the server render: no snapshot RPC", async () => {
    await GET(makeRequest() as never, routeContext());

    expect(
      scenario.calls.some((call) => call.method === "getSessionSnapshot"),
    ).toBe(false);
  });

  it("maps the worker's thinking envelope to the bootstrap shape", async () => {
    mockState.workerThinking = { level: "xhigh", levels: ["off", "xhigh"] };

    const res = await GET(makeRequest() as never, routeContext());
    const body = (await res.json()) as { thinking: { level: string } | null };

    expect(body.thinking).toEqual({ level: "xhigh" });
  });

  it("falls back to the DB model when the worker has none, and answers a never-run session with a null level", async () => {
    const res = await GET(makeRequest() as never, routeContext());
    const body = (await res.json()) as {
      model: { modelId: string | null } | null;
      thinking: { level: string | null } | null;
    };

    expect(body.model).toEqual({ modelId: "canSeeImages" });
    expect(body.thinking).toEqual({ level: null });
  });

  it("returns 404 when the session does not belong to the user", async () => {
    await db.delete(codingAgentSessions);

    const res = await GET(makeRequest() as never, routeContext());

    expect(res.status).toBe(404);
    expect(scenario.calls).toHaveLength(0);
  });

  it("costs one datum, not the request: a failing skills RPC degrades to null", async () => {
    scenario = worker.use({
      responders: {
        initializeSession: () => rpcResult({ ok: true }),
        getSessionModel: () => rpcResult({ model: null }),
        getSessionThinkingLevel: () => rpcResult({ thinking: null }),
        getSessionSkills: () => {
          throw new Error("worker exploded");
        },
        getSessionPrompts: () => rpcResult({ prompts: [] }),
      },
    });

    const res = await GET(makeRequest() as never, routeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      model: { modelId: "canSeeImages" },
      thinking: { level: null },
      skills: null,
      prompts: [],
      promptSessions: [{ sessionId: "s1", label: "Session A" }],
    });
  });

  it("answers empty lists for a session with no skills or prompts", async () => {
    mockState.skills = [];
    mockState.prompts = [];

    const res = await GET(makeRequest() as never, routeContext());
    const body = (await res.json()) as {
      skills: unknown[];
      prompts: unknown[];
    };

    expect(body.skills).toEqual([]);
    expect(body.prompts).toEqual([]);
  });

  it("reconciles a retired worker model against the catalog like the render does", async () => {
    mockState.workerModel = { providerId: "model-gateway", modelId: "Retired Worker Model" };
    mockState.rowModelId = "Qwen 3.8 Max";
    await db
      .update(codingAgentSessions)
      .set({ modelId: mockState.rowModelId })
      .where(eq(codingAgentSessions.sessionId, "s1"));

    const res = await GET(makeRequest() as never, routeContext());
    const body = (await res.json()) as { model: { modelId: string | null } | null };

    expect(body.model).toEqual({ modelId: null });
  });
});
