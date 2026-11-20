import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mockState = vi.hoisted(() => ({
  dbSession: undefined as
    | { sessionId: string; project: string; modelId: string | null }
    | undefined,
  snapshot: {
    messages: [],
    cursor: null as { epoch: string; seq: number } | null,
    running: false,
    pending: { steering: [], followUp: [] },
  },
  workerModel: null as { providerId: string; modelId: string } | null,
  workerThinking: null as { level: string; levels: string[] } | null,
  skills: [{ name: "tdd", description: "Test-driven development" }],
  prompts: [{ name: "plan", description: "Create plan", source: "project" }],
  sessions: [{ sessionId: "s1", label: "First session" }],
  rpcCalls: [] as Array<[string, unknown]>,
}));

vi.mock("@/lib/features/code/session-store", () => ({
  getSession: vi.fn(async () => mockState.dbSession),
  listSessions: vi.fn(async () => ({
    sessions: mockState.sessions,
    hasMore: false,
  })),
  touchSession: vi.fn(async () => undefined),
}));

vi.mock("@/lib/features/code/worker-client", () => ({
  WorkerClient: class {
    async getSessionSnapshot(params: unknown) {
      mockState.rpcCalls.push(["getSessionSnapshot", params]);
      return mockState.snapshot;
    }
    async getSessionModel(params: unknown) {
      mockState.rpcCalls.push(["getSessionModel", params]);
      return { model: mockState.workerModel };
    }
    async getSessionThinkingLevel(params: unknown) {
      mockState.rpcCalls.push(["getSessionThinkingLevel", params]);
      return { thinking: mockState.workerThinking };
    }
    async getSessionSkills(params: unknown) {
      mockState.rpcCalls.push(["getSessionSkills", params]);
      return { skills: mockState.skills };
    }
    async getSessionPrompts(params: unknown) {
      mockState.rpcCalls.push(["getSessionPrompts", params]);
      return { prompts: mockState.prompts };
    }
  },
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { loadCodingAgentBootstrap } from "@/lib/features/code/session-bootstrap";

const gateway = setupGatewayHarness();

beforeEach(async () => {
  await gateway.use();
  mockState.dbSession = {
    sessionId: "s1",
    project: "ai-chatbot",
    modelId: "canSeeImages",
  };
  mockState.snapshot = {
    messages: [],
    cursor: null,
    running: false,
    pending: { steering: [], followUp: [] },
  };
  mockState.workerModel = null;
  mockState.workerThinking = null;
  mockState.rpcCalls = [];
});

describe("loadCodingAgentBootstrap", () => {
  it("skips getSessionSkills and getSessionPrompts when snapshot cursor is null (unmaterialized session)", async () => {
    const bootstrap = await loadCodingAgentBootstrap({
      userId: "user-1",
      sessionId: "s1",
    });

    const methods = mockState.rpcCalls.map(([method]) => method);
    expect(methods).toContain("getSessionSnapshot");
    expect(methods).toContain("getSessionModel");
    expect(methods).not.toContain("getSessionSkills");
    expect(methods).not.toContain("getSessionPrompts");

    expect(bootstrap.skills).toBeNull();
    expect(bootstrap.prompts).toBeNull();
    expect(bootstrap.promptSessions).toBeNull();
    expect(bootstrap.modelId).toBe("canSeeImages");
  });

  it("loads skills and prompts once the worker snapshot has a cursor", async () => {
    mockState.snapshot = {
      messages: [],
      cursor: { epoch: "e1", seq: 3 },
      running: false,
      pending: { steering: [], followUp: [] },
    };

    const bootstrap = await loadCodingAgentBootstrap({
      userId: "user-1",
      sessionId: "s1",
    });

    const methods = mockState.rpcCalls.map(([method]) => method);
    expect(methods).toContain("getSessionSkills");
    expect(methods).toContain("getSessionPrompts");

    expect(bootstrap.skills).toEqual(mockState.skills);
    expect(bootstrap.prompts).toEqual(mockState.prompts);
    expect(bootstrap.promptSessions).toEqual([
      { sessionId: "s1", label: "First session" },
    ]);
  });

  it("ignores a retired dbSession.modelId and returns null when worker has no known model", async () => {
    mockState.dbSession = {
      sessionId: "s1",
      project: "ai-chatbot",
      modelId: "Qwen 3.8 Max",
    };
    mockState.workerModel = {
      providerId: "model-gateway",
      modelId: "Retired Worker Model",
    };

    const bootstrap = await loadCodingAgentBootstrap({
      userId: "user-1",
      sessionId: "s1",
    });

    expect(bootstrap.modelId).toBeNull();
  });

  it("keeps dbSession.modelId when it exists in the catalog and worker has no model", async () => {
    mockState.dbSession = {
      sessionId: "s1",
      project: "ai-chatbot",
      modelId: "canSeeImages",
    };

    const bootstrap = await loadCodingAgentBootstrap({
      userId: "user-1",
      sessionId: "s1",
    });

    expect(bootstrap.modelId).toBe("canSeeImages");
  });
});
