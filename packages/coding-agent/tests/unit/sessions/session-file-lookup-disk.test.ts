import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionRegistry } from "../../../src/session/session-registry";
import {
  findSessionFile,
  resolveSessionDir,
} from "../../../src/session/session-file-lookup";

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

/**
 * The runtime itself needs models and extensions; these tests only exercise
 * the disk reload seam, so `createAgentSessionRuntime` hands back a session
 * view over the real `SessionManager` the registry just opened.
 */
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createAgentSessionRuntime: async (
      _factory: unknown,
      options: {
        sessionManager: {
          getEntries: () => Array<{ type: string; message?: unknown }>;
        };
      },
    ) => ({
      session: {
        messages: options.sessionManager
          .getEntries()
          .filter((entry) => entry.type === "message")
          .map((entry) => entry.message),
        subscribe: () => () => {},
        dispose: () => {},
      },
    }),
  };
});

const fakeRuntimeFactory = (async () => ({})) as never;

describe("findSessionFile", () => {
  let root: string;
  let scopePath: string;
  let agentDir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "session-file-lookup-"));
    agentDir = path.join(root, "agent");
    scopePath = path.join(root, "sessions");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("resolves the transcript path inside the sessions directory", async () => {
    const name = "2026-01-02T03-04-05-678Z_s1.jsonl";
    const dir = resolveSessionDir(scopePath, agentDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, name), "");

    await expect(findSessionFile(scopePath, "s1", agentDir)).resolves.toBe(path.join(dir, name));
  });

  it("returns undefined when the sessions directory does not exist", async () => {
    await expect(findSessionFile(scopePath, "s1", agentDir)).resolves.toBeUndefined();
  });

  it("returns undefined when no transcript matches", async () => {
    mkdirSync(resolveSessionDir(scopePath, agentDir), { recursive: true });

    await expect(findSessionFile(scopePath, "s1", agentDir)).resolves.toBeUndefined();
  });

  it("fails closed when the transcript only exists in the host global agentDir", async () => {
    const fakeHome = path.join(root, "fake-home");
    const hostAgentDir = path.join(fakeHome, ".pi", "agent");
    const hostDir = resolveSessionDir(scopePath, hostAgentDir);
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(path.join(hostDir, "2026-01-02T03-04-05-678Z_legacy-s1.jsonl"), "");

    // The fake home recreates the conditions where the removed fallback would
    // have found this transcript; a directory-scoped lookup must not see it.
    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
    try {
      await expect(findSessionFile(scopePath, "legacy-s1", agentDir)).resolves.toBeUndefined();
      expect(homedirSpy).not.toHaveBeenCalled();
    } finally {
      homedirSpy.mockRestore();
    }
  });

  it("fails closed when the transcript only exists in the host historical prod scope", async () => {
    const fakeHome = path.join(root, "fake-home");
    const hostAgentDir = path.join(fakeHome, ".pi", "agent");
    const legacyProdScope = path.join(fakeHome, "coding-agent", "sessions");
    const hostDir = resolveSessionDir(legacyProdScope, hostAgentDir);
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(path.join(hostDir, "2026-01-02T03-04-05-678Z_legacy-s2.jsonl"), "");

    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
    try {
      await expect(findSessionFile(scopePath, "legacy-s2", agentDir)).resolves.toBeUndefined();
      expect(homedirSpy).not.toHaveBeenCalled();
    } finally {
      homedirSpy.mockRestore();
    }
  });

  it("fails closed for subagent transcripts that only exist in the host history", async () => {
    const fakeHome = path.join(root, "fake-home");
    const hostAgentDir = path.join(fakeHome, ".pi", "agent");
    const legacyProdSubagents = path.join(fakeHome, "coding-agent", "sessions", "subagents");
    const hostDir = resolveSessionDir(legacyProdSubagents, hostAgentDir);
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(path.join(hostDir, "2026-01-02T03-04-05-678Z_legacy-sub.jsonl"), "");

    const subagentsScope = path.join(scopePath, "subagents");
    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
    try {
      await expect(
        findSessionFile(subagentsScope, "legacy-sub", agentDir),
      ).resolves.toBeUndefined();
      expect(homedirSpy).not.toHaveBeenCalled();
    } finally {
      homedirSpy.mockRestore();
    }
  });

  it("resolves only the copy inside the active agentDir when the host also has one", async () => {
    const fakeHome = path.join(root, "fake-home");
    const hostAgentDir = path.join(fakeHome, ".pi", "agent");
    const hostDir = resolveSessionDir(scopePath, hostAgentDir);
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(path.join(hostDir, "2026-01-02T03-04-05-678Z_shared.jsonl"), "");

    const localDir = resolveSessionDir(scopePath, agentDir);
    mkdirSync(localDir, { recursive: true });
    const localName = "2026-01-02T03-04-05-678Z_shared.jsonl";
    writeFileSync(path.join(localDir, localName), "");

    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
    try {
      await expect(findSessionFile(scopePath, "shared", agentDir)).resolves.toBe(
        path.join(localDir, localName),
      );
      expect(homedirSpy).not.toHaveBeenCalled();
    } finally {
      homedirSpy.mockRestore();
    }
  });
});

describe("SessionRegistry.loadSessionFromDisk", () => {
  let root: string;
  let sessionsDir: string;
  let registry: SessionRegistry;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "session-disk-lookup-"));
    sessionsDir = path.join(root, "sessions");
    const projectsRoot = path.join(root, "projects");
    mkdirSync(path.join(projectsRoot, "demo"), { recursive: true });
    const agentDir = path.join(root, "agent");
    registry = new SessionRegistry(fakeRuntimeFactory, { sessionsDir, projectsRoot, agentDir });
  });

  afterEach(() => {
    registry.clear();
    rmSync(root, { recursive: true, force: true });
  });

  /** Writes a real Pi transcript through the SDK into `dir` and returns its path. */
  function createTranscript(id: string, text: string, dir = sessionsDir): string {
    const manager = SessionManager.create(
      dir,
      resolveSessionDir(dir, path.join(root, "agent")),
      { id },
    );
    manager.appendMessage({
      role: "user",
      content: text,
      timestamp: Date.now(),
    } as never);
    // Pi defers the write until an assistant message lands.
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `ack ${id}` }],
      api: "messages",
      provider: "model-gateway",
      model: "test-model",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    } as never);
    const file = manager.getSessionFile();
    expect(file).toBeDefined();
    return file!;
  }

  function messageTexts(entry: NonNullable<Awaited<ReturnType<SessionRegistry["loadSessionFromDisk"]>>>): string {
    const session = entry.runtime.session as unknown as { messages: unknown[] };
    return JSON.stringify(session.messages);
  }

  it("loads the requested transcript among other sessions", async () => {
    createTranscript("alpha", "hello from alpha");
    createTranscript("beta", "hello from beta");
    createTranscript("not-alpha", "hello from the decoy");

    const entry = await registry.loadSessionFromDisk("alpha", "demo");

    expect(entry).toBeDefined();
    expect(entry!.sessionId).toBe("alpha");
    const text = messageTexts(entry!);
    expect(text).toContain("hello from alpha");
    expect(text).not.toContain("hello from beta");
    expect(text).not.toContain("hello from the decoy");
  });

  it("returns undefined without registering anything when the session is not on disk", async () => {
    createTranscript("alpha", "hello from alpha");

    await expect(registry.loadSessionFromDisk("missing", "demo")).resolves.toBeUndefined();
    expect(registry.getRaw("missing")).toBeUndefined();
  });

  it("ignores unreadable foreign transcripts", async () => {
    createTranscript("alpha", "hello from alpha");
    const dir = resolveSessionDir(sessionsDir, path.join(root, "agent"));
    writeFileSync(path.join(dir, "2026-01-01T00-00-00-000Z_corrupt.jsonl"), "not a pi session");
    writeFileSync(path.join(dir, "2026-01-01T00-00-00-000Z_truncated.jsonl"), "");

    const entry = await registry.loadSessionFromDisk("alpha", "demo");

    expect(entry?.sessionId).toBe("alpha");
    expect(messageTexts(entry!)).toContain("hello from alpha");
  });

  it("refuses a transcript whose header session id does not match", async () => {
    const dir = resolveSessionDir(sessionsDir, path.join(root, "agent"));
    mkdirSync(dir, { recursive: true });
    const mismatched = path.join(dir, "2026-01-01T00-00-00-000Z_broken.jsonl");
    writeFileSync(
      mismatched,
      `${JSON.stringify({
        type: "session",
        version: 1,
        id: "some-other-session",
        timestamp: "2026-01-01T00:00:00.000Z",
        cwd: "/tmp",
      })}\n`,
    );

    await expect(registry.loadSessionFromDisk("broken", "demo")).resolves.toBeUndefined();
    expect(registry.getRaw("broken")).toBeUndefined();
  });

  it("loads subagent transcripts from the subagents session directory", async () => {
    const subagentsDir = path.join(sessionsDir, "subagents");
    createTranscript("subagent-1", "hello from the subagent", subagentsDir);

    const entry = await registry.loadSessionFromDisk("subagent-1", "demo", undefined, {
      sessionsSubdir: "subagents",
      parentSessionId: "parent",
    });

    expect(entry?.sessionId).toBe("subagent-1");
    expect(entry?.parentSessionId).toBe("parent");
    expect(messageTexts(entry!)).toContain("hello from the subagent");
  });
});
