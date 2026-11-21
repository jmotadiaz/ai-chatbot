import { describe, it, expect, vi, beforeEach } from "vitest";
import { rpcResult } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    <T>(handler: T) =>
    async (req: Request) =>
      (handler as never as (user: { id: string }, req: Request) => Promise<Response>)(
        { id: "user-1" },
        req,
      ),
}));

const mockState: {
  dbSession: Record<string, unknown> | undefined;
  thinking: { level: string; levels: string[] } | null;
} = {
  dbSession: undefined,
  thinking: null,
};

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(async () => mockState.dbSession),
}));

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/thinking-level/route";

/**
 * The worker is substituted at its HTTP seam (ADR 0016): MSW answers
 * `POST <worker>/rpc` and the route, the `WorkerClient` and the session store
 * run for real. The double is provider-owned (`coding-agent/testing`).
 */
const worker = setupWorkerHarness();

let scenario: WorkerScenario;

function makeGetRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/thinking-level");
}

function thinkingLevelCall() {
  return scenario.calls.find((call) => call.method === "getSessionThinkingLevel");
}

beforeEach(() => {
  mockState.dbSession = {
    sessionId: "s1",
    project: "p",
    modelId: "Deepseek v4 Pro",
  };
  mockState.thinking = null;
  scenario = worker.use({
    responders: {
      getSessionThinkingLevel: () => rpcResult({ thinking: mockState.thinking }),
    },
  });
});

describe("GET /api/agent/code/sessions/[sessionId]/thinking-level", () => {
  it("returns the worker's level and available levels", async () => {
    mockState.thinking = { level: "high", levels: ["off", "high", "xhigh"] };

    const res = await GET(makeGetRequest() as never);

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
    const res = await GET(makeGetRequest() as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ thinking: null });
  });

  it("returns 404 when the session does not exist", async () => {
    mockState.dbSession = undefined;

    const res = await GET(makeGetRequest() as never);

    expect(res.status).toBe(404);
    expect(scenario.calls).toHaveLength(0);
  });
});
