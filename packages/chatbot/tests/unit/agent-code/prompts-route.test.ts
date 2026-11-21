import { describe, it, expect, vi, beforeEach } from "vitest";
import { rpcErrorReply, rpcResult } from "coding-agent/testing";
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

const mockState = {
  dbSession: undefined as Record<string, unknown> | undefined,
  sessions: [] as { sessionId: string; label: string | null }[],
  prompts: [] as unknown[],
  workerError: undefined as string | undefined,
};

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(async () => mockState.dbSession),
  listSessions: vi.fn(async () => ({
    sessions: mockState.sessions,
    hasMore: false,
  })),
}));

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/prompts/route";

/**
 * The worker is substituted at its HTTP seam (ADR 0016): MSW answers
 * `POST <worker>/rpc` and the route, the `WorkerClient` and the session store
 * run for real.
 */
const worker = setupWorkerHarness();

let scenario: WorkerScenario;

function makeRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/prompts");
}

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

beforeEach(() => {
  mockState.dbSession = { sessionId: "s1", project: "p" };
  mockState.sessions = [
    { sessionId: "s1", label: "Session A" },
    { sessionId: "s2", label: "Session B" },
  ];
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
});

describe("GET /api/agent/code/sessions/[sessionId]/prompts", () => {
  it("returns prompts and the labeled sessions of the project", async () => {
    const res = await GET(makeRequest() as never);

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
    await GET(makeRequest() as never);

    expect(calls("initializeSession")[0]?.params).toEqual({
      userId: "user-1",
      sessionId: "s1",
      project: "p",
    });
    expect(scenario.calls.map((call) => call.method)).toEqual([
      "initializeSession",
      "getSessionPrompts",
    ]);
  });

  it("returns empty lists with 404 when the session is not found", async () => {
    mockState.dbSession = undefined;

    const res = await GET(makeRequest() as never);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ prompts: [], sessions: [] });
    expect(scenario.calls).toHaveLength(0);
  });

  it("returns 400 with the worker error message when the worker call fails", async () => {
    mockState.workerError = "worker exploded";

    const res = await GET(makeRequest() as never);

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    // The route forwards `err.message` verbatim; the client prefixes worker
    // failures, so only the worker's own text is asserted here.
    expect(body.error).toContain("worker exploded");
  });
});
