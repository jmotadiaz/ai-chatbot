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
  workerModel: { providerId: string; modelId: string } | null;
} = {
  dbSession: undefined,
  workerModel: null,
};

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(async () => mockState.dbSession),
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/model/route";

/**
 * Both seams the route touches are answered in-process, each by its provider's
 * toolkit: the PUBLIC Model Gateway catalog through `setupGatewayHarness` and
 * the worker RPC through `setupWorkerHarness` (ADR 0016 — the worker double is
 * provider-owned and answers outside the package, so the route and the
 * `WorkerClient` run for real). Nothing listens on a port.
 */
const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;

function makeRequest() {
  return new Request("http://test/api/agent/code/sessions/s1/model");
}

beforeEach(async () => {
  await gateway.use();
  mockState.dbSession = {
    sessionId: "s1",
    project: "p",
    modelId: "canSeeImages",
  };
  mockState.workerModel = null;
  scenario = worker.use({
    responders: {
      getSessionModel: () => rpcResult({ model: mockState.workerModel }),
    },
  });
});

function modelCall() {
  return scenario.calls.find((call) => call.method === "getSessionModel");
}

describe("GET /api/agent/code/sessions/[sessionId]/model", () => {
  it("returns the worker's model id when the catalog knows it", async () => {
    // Single Gateway provider: Pi's id is the catalog id, verbatim.
    mockState.workerModel = { providerId: "model-gateway", modelId: "basicChat" };

    const res = await GET(makeRequest() as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ modelId: "basicChat" });
    expect(modelCall()?.params).toEqual({
      sessionId: "s1",
      project: "p",
    });
  });

  it("falls back to the DB model when the worker has no session material", async () => {
    mockState.workerModel = null;

    const res = await GET(makeRequest() as never);

    expect(await res.json()).toEqual({ modelId: "canSeeImages" });
  });

  it("falls back to the DB model when the worker model is not a known chat model", async () => {
    mockState.workerModel = { providerId: "other-provider", modelId: "mystery" };

    const res = await GET(makeRequest() as never);

    expect(await res.json()).toEqual({ modelId: "canSeeImages" });
  });

  it("returns null when both the worker model and persisted DB model are retired from the catalog", async () => {
    mockState.workerModel = { providerId: "model-gateway", modelId: "Retired Worker Model" };
    mockState.dbSession = {
      sessionId: "s1",
      project: "p",
      modelId: "Qwen 3.8 Max",
    };

    const res = await GET(makeRequest() as never);

    expect(await res.json()).toEqual({ modelId: null });
  });

  it("returns null when neither the worker nor the DB know a model", async () => {
    mockState.dbSession = { sessionId: "s1", project: "p", modelId: null };

    const res = await GET(makeRequest() as never);

    expect(await res.json()).toEqual({ modelId: null });
  });

  it("returns 404 when the session does not belong to the user", async () => {
    mockState.dbSession = undefined;

    const res = await GET(makeRequest() as never);

    expect(res.status).toBe(404);
  });
});
