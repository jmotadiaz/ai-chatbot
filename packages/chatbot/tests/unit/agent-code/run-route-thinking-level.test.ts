import { describe, it, expect, vi, beforeEach } from "vitest";
import { rpcStream } from "coding-agent/testing";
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
} = {
  dbSession: undefined,
};

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(async () => mockState.dbSession),
  touchSession: vi.fn(async () => {}),
  updatePiSessionId: vi.fn(async () => {}),
  updateSessionLabel: vi.fn(async () => {}),
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { POST } from "@/app/(chat)/api/agent/code/route";

/**
 * The route reads the PUBLIC Model Gateway catalog (model validation and each
 * model's default thinking level) and then starts a worker run. Both seams are
 * answered in-process by their providers' toolkits: `setupGatewayHarness` for
 * the catalog, `setupWorkerHarness` for the RPC (ADR 0016). The route and the
 * `WorkerClient` run for real; nothing listens on a port.
 */
const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

interface PromptParams {
  modelId?: string;
  thinkingLevel?: string;
}

function initParams(index = 0) {
  return calls("initializeSession")[index]!.params as PromptParams;
}

function promptParams(index = 0) {
  return calls("sendPrompt")[index]!.params as PromptParams;
}

function makeRequest(
  options: { modelId?: string; thinkingLevel?: string; runId?: string } = {},
) {
  const { modelId = "canProduceReasoning", thinkingLevel, runId = "r1" } = options;
  return new Request("http://test/api/agent/code", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      threadId: "s1",
      context: [
        { description: "project", value: "p" },
        { description: "sessionId", value: "s1" },
        { description: "modelId", value: modelId },
        ...(thinkingLevel === undefined
          ? []
          : [{ description: "thinkingLevel", value: thinkingLevel }]),
      ],
      messages: [{ id: "u1", role: "user", content: "hola" }],
      runId,
    }),
  });
}

beforeEach(async () => {
  await gateway.use();
  mockState.dbSession = {
    sessionId: "s1",
    project: "p",
    label: null,
  };
  // A run with no events: this suite is about what the route decides to send.
  scenario = worker.use({ responders: { sendPrompt: () => rpcStream([]) } });
});

describe("POST /api/agent/code", () => {
  it("forwards the level the prompt carries", async () => {
    const res = await POST(makeRequest({ thinkingLevel: "low" }) as never);

    expect(res.status).toBe(200);
    expect(initParams().modelId).toBe("canProduceReasoning");
    expect(promptParams().modelId).toBe("canProduceReasoning");
    expect(promptParams().thinkingLevel).toBe("low");
  });

  it("falls back to the catalog default when the prompt carries no level", async () => {
    const res = await POST(makeRequest() as never);

    expect(res.status).toBe(200);
    expect(promptParams().thinkingLevel).toBe("medium");
  });

  it("falls back to the catalog default when the level is not a valid one", async () => {
    const res = await POST(makeRequest({ thinkingLevel: "ultra" }) as never);

    expect(res.status).toBe(200);
    expect(promptParams().thinkingLevel).toBe("medium");
  });

  it("uses each model's own catalog default", async () => {
    const res = await POST(
      makeRequest({ modelId: "basicChat", runId: "r2" }) as never,
    );

    expect(res.status).toBe(200);
    expect(promptParams().thinkingLevel).toBeUndefined();
  });
});
