import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { rpcErrorReply, rpcResult } from "coding-agent/testing";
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

const mockState = {
  prompts: [] as unknown[],
  workerError: undefined as string | undefined,
};

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/prompts/route";

/**
 * The worker is substituted at its HTTP seam (ADR 0016): MSW answers
 * `POST <worker>/rpc` and the route, the `WorkerClient` and the session store
 * run for real (in-memory PGlite).
 */
const worker = setupWorkerHarness();

let scenario: WorkerScenario;
let db: Awaited<ReturnType<typeof setupTestDb>>;

function makeRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/prompts");
}

function routeContext() {
  return { params: Promise.resolve({ sessionId: "s1" }) };
}

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "prompts-route@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  mockState.prompts = [{ name: "code-review-session" }];
  mockState.workerError = undefined;
  scenario = worker.use({
    responders: {
      getSessionPrompts: () =>
        mockState.workerError
          ? rpcErrorReply(-32603, mockState.workerError)
          : rpcResult({ prompts: mockState.prompts }),
    },
  });
  // The session picker lists the labeled rows of the project, most recently
  // updated first: "s1" carries the newer stamp so it leads the assertion.
  await db.insert(codingAgentSessions).values([
    {
      userId: USER_ID,
      sessionId: "s2",
      project: "p",
      label: "Session B",
      updatedAt: new Date(1000),
    },
    {
      userId: USER_ID,
      sessionId: "s1",
      project: "p",
      label: "Session A",
      updatedAt: new Date(2000),
    },
  ]);
});

describe("GET /api/agent/code/sessions/[sessionId]/prompts", () => {
  it("returns prompts and the labeled sessions of the project", async () => {
    const res = await GET(makeRequest(), routeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      prompts: [{ name: "code-review-session" }],
      sessions: [
        { sessionId: "s1", label: "Session A" },
        { sessionId: "s2", label: "Session B" },
      ],
    });
  });

  it("initializes the worker session with the db project before listing prompts", async () => {
    await GET(makeRequest(), routeContext());

    expect(calls("initializeSession")[0]?.params).toEqual({
      userId: USER_ID,
      sessionId: "s1",
      project: "p",
    });
    expect(scenario.calls.map((call) => call.method)).toEqual([
      "initializeSession",
      "getSessionPrompts",
    ]);
  });

  it("returns empty lists with 404 when the session is not found", async () => {
    await db.delete(codingAgentSessions).where(eq(codingAgentSessions.sessionId, "s1"));

    const res = await GET(makeRequest(), routeContext());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ prompts: [], sessions: [] });
    expect(scenario.calls).toHaveLength(0);
  });

  it("returns 400 with the worker error message when the worker call fails", async () => {
    mockState.workerError = "worker exploded";

    const res = await GET(makeRequest(), routeContext());

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    // The route forwards `err.message` verbatim; the client prefixes worker
    // failures, so only the worker's own text is asserted here.
    expect(body.error).toContain("worker exploded");
  });
});
