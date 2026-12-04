import { beforeEach, describe, expect, it, beforeAll, vi } from "vitest";
import { rpcResult } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("server-only", () => ({}));

const { USER_ID } = vi.hoisted(() => ({
  USER_ID: "00000000-0000-0000-0000-00000000a11c",
}));

const state = {
  dbModelId: "canSeeImages" as string | null,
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
};

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { loadCodingAgentBootstrap } from "@/lib/features/code/bridge";

/**
 * The bootstrap reads the PUBLIC Model Gateway catalog and the worker RPC; both
 * are answered in-process by their providers' toolkits, and the session store
 * runs for real on an in-memory PGlite database (ADR 0016).
 */
const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;

function methods() {
  return scenario.calls.map((call) => call.method);
}

let db: Awaited<ReturnType<typeof setupTestDb>>;

async function seedSession(input: {
  sessionId: string;
  project: string;
  modelId: string | null;
  label?: string;
}) {
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: input.sessionId,
    project: input.project,
    modelId: input.modelId,
    label: input.label ?? null,
  });
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "bootstrap@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  await gateway.use();
  state.dbModelId = "canSeeImages";
  state.snapshot = {
    messages: [],
    cursor: null,
    running: false,
    pending: { steering: [], followUp: [] },
  };
  state.workerModel = null;
  state.workerThinking = null;
  scenario = worker.use({
    responders: {
      getSessionSnapshot: () => rpcResult(state.snapshot),
      getSessionModel: () => rpcResult({ model: state.workerModel }),
      getSessionThinkingLevel: () => rpcResult({ thinking: state.workerThinking }),
      getSessionSkills: () => rpcResult({ skills: state.skills }),
      getSessionPrompts: () => rpcResult({ prompts: state.prompts }),
    },
  });
});

describe("loadCodingAgentBootstrap", () => {
  it("skips getSessionSkills and getSessionPrompts when snapshot cursor is null (unmaterialized session)", async () => {
    await seedSession({ sessionId: "s1", project: "ai-chatbot", modelId: state.dbModelId });
    const bootstrap = await loadCodingAgentBootstrap({
      userId: USER_ID,
      sessionId: "s1",
    });

    expect(methods()).toContain("getSessionSnapshot");
    expect(methods()).toContain("getSessionModel");
    expect(methods()).not.toContain("getSessionSkills");
    expect(methods()).not.toContain("getSessionPrompts");

    expect(bootstrap.skills).toBeNull();
    expect(bootstrap.prompts).toBeNull();
    expect(bootstrap.promptSessions).toBeNull();
    expect(bootstrap.modelId).toEqual({ modelId: "canSeeImages" });
  });

  it("loads skills and prompts once the worker snapshot has a cursor", async () => {
    state.snapshot = {
      messages: [],
      cursor: { epoch: "e1", seq: 3 },
      running: false,
      pending: { steering: [], followUp: [] },
    };
    // The labeled row the prompt form's session picker pairs with the prompts.
    await seedSession({ sessionId: "s1", project: "ai-chatbot", modelId: state.dbModelId, label: "First session" });

    const bootstrap = await loadCodingAgentBootstrap({
      userId: USER_ID,
      sessionId: "s1",
    });

    expect(methods()).toContain("getSessionSkills");
    expect(methods()).toContain("getSessionPrompts");

    expect(bootstrap.skills).toEqual(state.skills);
    expect(bootstrap.prompts).toEqual(state.prompts);
    expect(bootstrap.promptSessions).toEqual([
      { sessionId: "s1", label: "First session" },
    ]);
  });

  it("ignores a retired dbSession.modelId and returns null when worker has no known model", async () => {
    await seedSession({ sessionId: "s1", project: "ai-chatbot", modelId: "Qwen 3.8 Max" });
    state.workerModel = {
      providerId: "model-gateway",
      modelId: "Retired Worker Model",
    };

    const bootstrap = await loadCodingAgentBootstrap({
      userId: USER_ID,
      sessionId: "s1",
    });

    // Tri-state: the server asked and the answer is "no known model yet".
    expect(bootstrap.modelId).toEqual({ modelId: null });
  });

  it("keeps dbSession.modelId when it exists in the catalog and worker has no model", async () => {
    await seedSession({ sessionId: "s1", project: "ai-chatbot", modelId: "canSeeImages" });

    const bootstrap = await loadCodingAgentBootstrap({
      userId: USER_ID,
      sessionId: "s1",
    });

    expect(bootstrap.modelId).toEqual({ modelId: "canSeeImages" });
  });
});
