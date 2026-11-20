import { describe, it, expect, vi, beforeEach } from "vitest";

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
  modelParams: unknown[];
} = vi.hoisted(() => ({
  dbSession: undefined,
  workerModel: null,
  modelParams: [] as unknown[],
}));

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(async () => mockState.dbSession),
}));

vi.mock("@/lib/features/code/worker-client", () => ({
  WorkerClient: class {
    async getSessionModel(params: unknown) {
      mockState.modelParams.push(params);
      return { model: mockState.workerModel };
    }
  },
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { GET } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/model/route";

/**
 * The route resolves the model id against the PUBLIC Model Gateway catalog: a
 * real Gateway HTTP call, answered in-process by MSW with the consumer catalog
 * (`setupGatewayHarness`). No gateway listens on `:4001`.
 */
const gateway = setupGatewayHarness();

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
  mockState.modelParams = [];
});

describe("GET /api/agent/code/sessions/[sessionId]/model", () => {
  it("returns the worker's model id when the catalog knows it", async () => {
    // Single Gateway provider: Pi's id is the catalog id, verbatim.
    mockState.workerModel = { providerId: "model-gateway", modelId: "basicChat" };

    const res = await GET(makeRequest() as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ modelId: "basicChat" });
    expect(mockState.modelParams[0]).toEqual({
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
