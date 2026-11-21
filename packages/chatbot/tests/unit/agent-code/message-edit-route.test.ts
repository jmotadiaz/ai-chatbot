import { describe, it, expect, vi, beforeEach } from "vitest";
import { rpcErrorReply, rpcStream } from "coding-agent/testing";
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

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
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

const mockState: {
  dbSession: { project: string; label?: string | null };
  rejectPrompt: string | undefined;
} = {
  dbSession: { project: "p", label: "first question" },
  rejectPrompt: undefined,
};

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(() => Promise.resolve(mockState.dbSession)),
  touchSession: vi.fn().mockResolvedValue(undefined),
  updateSessionLabel: vi.fn().mockResolvedValue(undefined),
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { POST } from "@/app/(chat)/api/agent/code/route";

const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;

function makeRequest(forwardedProps: Record<string, unknown>) {
  return new Request("http://test/api/agent/code", {
    method: "POST",
    body: JSON.stringify({
      threadId: "s",
      runId: "run-1",
      context: [
        { description: "project", value: "p" },
        { description: "sessionId", value: "s" },
        { description: "modelId", value: "Deepseek v4.1 Flash" },
      ],
      messages: [
        { id: "u1", role: "user", content: "first question" },
        { id: "a1", role: "assistant", content: "answer" },
        { id: "u2", role: "user", content: "edited second question" },
      ],
      forwardedProps,
    }),
  });
}

function sendPromptCalls() {
  return scenario.calls.filter((call) => call.method === "sendPrompt");
}

function sendPromptParams(index = 0) {
  return sendPromptCalls()[index]!.params as {
    prompt?: string;
    branchFromMessageId?: string;
  };
}

beforeEach(async () => {
  await gateway.use();
  mockState.dbSession = { project: "p", label: "first question" };
  mockState.rejectPrompt = undefined;
  scenario = worker.use({
    responders: {
      sendPrompt: () =>
        mockState.rejectPrompt
          ? rpcErrorReply(409, mockState.rejectPrompt)
          : rpcStream([]),
    },
  });
});

describe("POST /api/agent/code with a Message Edit", () => {
  it("forwards branchFromMessageId to the worker inside the same sendPrompt call", async () => {
    const response = await POST(makeRequest({ branchFromMessageId: "u2" }));

    expect(response.status).toBe(200);
    expect(sendPromptCalls()).toHaveLength(1);
    // One atomic call: the rewind travels with the prompt, never as a
    // separate RPC (ADR 0015).
    expect(sendPromptParams().branchFromMessageId).toBe("u2");
    // The prompt is still the tail message's text, unchanged by the branch.
    expect(sendPromptParams().prompt).toBe("edited second question");
  });

  it("forwards no branch when there is no Message Edit", async () => {
    await POST(makeRequest({}));

    expect(sendPromptParams().branchFromMessageId).toBeUndefined();
  });

  it("rejects a malformed branchFromMessageId instead of forwarding a silent no-op", async () => {
    const empty = await POST(makeRequest({ branchFromMessageId: "" }));
    expect(empty.status).toBe(400);

    const notString = await POST(makeRequest({ branchFromMessageId: 42 }));
    expect(notString.status).toBe(400);

    expect(sendPromptCalls()).toHaveLength(0);
  });

  it("answers a pre-stream rejection with the worker's own status and message", async () => {
    // Editing a message while a turn is running: the worker rejects before the
    // stream exists, so the route must not start an SSE run (ticket 06).
    mockState.rejectPrompt = "Cannot edit a message while the agent is running";

    const response = await POST(makeRequest({ branchFromMessageId: "u2" }));

    // Plain text, not `{error}`: `@ag-ui/client` renders a non-2xx as
    // `HTTP <status>: <body>` and JSON-stringifies a JSON body, so an envelope
    // would reach the composer banner as `HTTP 409: {"error":"…"}` instead of
    // the worker's message verbatim (US8/US18, same contract as the queue
    // routes).
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe(
      "Cannot edit a message while the agent is running",
    );
  });
});
