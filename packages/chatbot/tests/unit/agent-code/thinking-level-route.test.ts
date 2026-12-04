import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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
  thinking: { level: string; levels: string[] } | null;
} = {
  thinking: null,
};

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/thinking-level/route";

/**
 * The worker is substituted at its HTTP seam (ADR 0016): MSW answers
 * `POST <worker>/rpc` and the route, the `WorkerClient` and the session store
 * run for real (in-memory PGlite). The double is provider-owned
 * (`coding-agent/testing`).
 */
const worker = setupWorkerHarness();

let scenario: WorkerScenario;
let db: Awaited<ReturnType<typeof setupTestDb>>;

function makeGetRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/thinking-level");
}

function routeContext() {
  return { params: Promise.resolve({ sessionId: "s1" }) };
}

function thinkingLevelCall() {
  return scenario.calls.find((call) => call.method === "getSessionThinkingLevel");
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "thinking-route@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  mockState.thinking = null;
  scenario = worker.use({
    responders: {
      getSessionThinkingLevel: () => rpcResult({ thinking: mockState.thinking }),
    },
  });
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: "s1",
    project: "p",
    modelId: "Deepseek v4 Pro",
  });
});

describe("GET /api/agent/code/sessions/[sessionId]/thinking-level", () => {
  it("returns the worker's level and available levels", async () => {
    mockState.thinking = { level: "high", levels: ["off", "high", "xhigh"] };

    const res = await GET(makeGetRequest(), routeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      thinking: { level: "high", levels: ["off", "high", "xhigh"] },
    });
    expect(thinkingLevelCall()?.params).toEqual({
      sessionId: "s1",
      project: "p",
    });
  });

  it("returns thinking: null when the worker has no session yet", async () => {
    const res = await GET(makeGetRequest(), routeContext());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ thinking: null });
  });

  it("returns 404 when the session does not exist", async () => {
    await db.delete(codingAgentSessions);

    const res = await GET(makeGetRequest(), routeContext());

    expect(res.status).toBe(404);
    expect(scenario.calls).toHaveLength(0);
  });
});
