import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionEventLog } from "../../../src/agui/event-log";
import { SessionRegistry } from "../../../src/session/session-registry";
import { SessionQueries } from "../../../src/session/session-queries";

function makeSession(skills: Array<{ name: string; description: string; filePath?: string; baseDir?: string }> = []) {
  return {
    messages: [],
    isStreaming: false,
    thinkingLevel: "high",
    getAvailableThinkingLevels: () => ["off", "high", "xhigh"],
    setThinkingLevel: vi.fn(),
    resourceLoader: { getSkills: () => ({ skills }), getExtensions: () => ({ extensions: [] }), getAppendSystemPrompt: () => [] },
    systemPrompt: "",
    model: { provider: "opencode-go", id: "model-a" },
  };
}

describe("SessionQueries (deep module)", () => {
  let registry: SessionRegistry;
  let queries: SessionQueries;
  let projectsRoot: string;

  beforeEach(() => {
    // DI through the constructor (ADR 0011 §6): the test's projectsRoot travels
    // in the registry, never through process.env.
    projectsRoot = mkdtempSync(join(tmpdir(), "sq-"));
    registry = new SessionRegistry(undefined, { projectsRoot });
    queries = new SessionQueries(registry);
  });

  afterEach(() => {
    rmSync(projectsRoot, { recursive: true, force: true });
  });

  function seed(sessionId: string, project: string, session: unknown) {
    registry.set(sessionId, {
      sessionId,
      project,
      runtime: { session } as never,
      eventLog: new SessionEventLog(),
    });
  }

  it("returns session skills as sorted UI-safe metadata", () => {
    seed("s1", "p", makeSession([
      { name: "b", description: "B" },
      { name: "a", description: "A" },
    ]));
    const skills = queries.getSessionSkills("s1");
    expect(skills).toEqual([
      { name: "a", description: "A" },
      { name: "b", description: "B" },
    ]);
  });

  it("lists prompts of the session's project only", () => {
    const promptsDirA = join(projectsRoot, "p-a", ".agents", "prompts");
    const promptsDirB = join(projectsRoot, "p-b", ".agents", "prompts");
    mkdirSync(promptsDirA, { recursive: true });
    mkdirSync(promptsDirB, { recursive: true });
    writeFileSync(join(promptsDirA, "prompt-a.prompty"), "---\nname: prompt-a\ndescription: a\n---\n\nbody A");
    writeFileSync(join(promptsDirB, "prompt-b.prompty"), "---\nname: prompt-b\ndescription: b\n---\n\nbody B");

    seed("s-a", "p-a", makeSession());
    const names = queries.getSessionPrompts("s-a").map((p) => p.name);
    expect(names).toContain("prompt-a");
    expect(names).not.toContain("prompt-b");
  });

  it("resolves prompt names against the session's project catalog", () => {
    const dirA = join(projectsRoot, "p-a", ".agents", "prompts");
    const dirB = join(projectsRoot, "p-b", ".agents", "prompts");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, "shared.prompty"), "---\nname: shared\ndescription: s\n---\n\nfrom A");
    writeFileSync(join(dirB, "shared.prompty"), "---\nname: shared\ndescription: s\n---\n\nfrom B");

    seed("s-a", "p-a", makeSession());
    seed("s-b", "p-b", makeSession());

    expect(queries.resolvePrompt("s-a", "shared", {}).text).toBe("from A");
    expect(queries.resolvePrompt("s-b", "shared", {}).text).toBe("from B");
  });

  it("returns session messages via agui conversion (history path)", async () => {
    const session = {
      messages: [{ role: "user", content: "hello", timestamp: 123 }],
      isStreaming: false,
    };
    seed("s1", "p", session);
    const msgs = await queries.getSessionMessages("s1");
    expect(msgs[0]).toMatchObject({ role: "user" });
  });

  it("throws when accessing subagent message without parent guard", async () => {
    registry.set("child-1", {
      sessionId: "child-1",
      project: "p",
      parentSessionId: "parent-1",
      runtime: { session: makeSession() } as never,
      eventLog: new SessionEventLog(),
    });
    await expect(queries.getSessionMessages("child-1")).rejects.toThrow("Subagent session requires valid parent session id");
    await expect(queries.getSessionMessages("child-1", undefined, "parent-1")).resolves.toBeDefined();
  });

  it("returns model and thinking level as read models", async () => {
    const session = {
      thinkingLevel: "high",
      getAvailableThinkingLevels: () => ["off", "high"],
      model: { provider: "opencode-go", id: "model-a" },
      isStreaming: false,
      messages: [],
    };
    seed("s1", "p", session);
    expect(await queries.getSessionModel("s1")).toEqual({ providerId: "opencode-go", modelId: "model-a" });
    expect(await queries.getSessionThinkingLevel("s1")).toEqual({ level: "high", levels: ["off", "high"] });
  });

  describe("getSessionSnapshot pending queues (ticket 04 rehydration)", () => {
    it("reports the surviving steering and follow-up queues", async () => {
      seed("s-pending", "p", {
        messages: [],
        isStreaming: true,
        getSteeringMessages: () => ["steer now"],
        getFollowUpMessages: () => ["after this"],
      });
      const snapshot = await queries.getSessionSnapshot("s-pending");
      expect(snapshot.running).toBe(true);
      expect(snapshot.pending).toEqual({
        steering: ["steer now"],
        followUp: ["after this"],
      });
    });

    it("reports empty queues when nothing is armed", async () => {
      seed("s-empty", "p", {
        messages: [],
        isStreaming: false,
        getSteeringMessages: () => [],
        getFollowUpMessages: () => [],
      });
      const snapshot = await queries.getSessionSnapshot("s-empty");
      expect(snapshot.running).toBe(false);
      expect(snapshot.pending).toEqual({ steering: [], followUp: [] });
    });

    it("degrades to empty queues when the session lacks queue readers", async () => {
      seed("s-legacy", "p", makeSession());
      const snapshot = await queries.getSessionSnapshot("s-legacy");
      expect(snapshot.pending).toEqual({ steering: [], followUp: [] });
    });

    it("reports empty queues for an unknown session", async () => {
      const snapshot = await queries.getSessionSnapshot("missing");
      expect(snapshot).toMatchObject({
        cursor: null,
        running: false,
        pending: { steering: [], followUp: [] },
        turnFiles: {},
      });
    });

    it("projects persisted turnFiles from the active branch in a single pass", async () => {
      let branchCalls = 0;
      seed("s-turn-files", "p", {
        messages: [],
        isStreaming: false,
        sessionManager: {
          getBranch: () => {
            branchCalls += 1;
            return [
              {
                type: "message",
                id: "e1",
                parentId: null,
                message: {
                  role: "assistant",
                  content: [{ type: "text", text: "Done" }],
                  messageId: "pk-a1",
                },
              },
              {
                type: "custom",
                id: "e2",
                parentId: "e1",
                customType: "turn_files",
                data: {
                  runId: "r1",
                  assistantMessageId: "pk-a1",
                  files: [{ path: "src/index.ts", status: "modified" }],
                },
              },
            ];
          },
        },
      });
      const snapshot = await queries.getSessionSnapshot("s-turn-files");
      expect(branchCalls).toBe(1);
      expect(snapshot.turnFiles).toEqual({
        "pk-a1": [{ path: "src/index.ts", status: "modified" }],
      });
    });
  });
});
