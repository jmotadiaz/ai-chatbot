import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager, type SessionMessageEntry } from "@earendil-works/pi-coding-agent";

const trace = vi.hoisted(() => ({
  events: [] as Array<{ level: string; eventName: string; payload: unknown }>,
}));

vi.mock("tracing", () => {
  const record =
    (level: string) =>
    (eventName: string, payload?: unknown): void => {
      trace.events.push({ level, eventName, payload });
    };
  return {
    isTracingEnabled: () => true,
    acquireTraceSink: async () => null,
    releaseTraceSink: async () => {},
    retainTraceSink: () => async () => {},
    getTraceLogger: () => ({
      debug: record("debug"),
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      startTimer: () => () => {},
    }),
  };
});

const {
  SessionMessageIdentity,
  attachMessageIdentityGate,
  createSessionManager,
  getSessionMessageIdentity,
  openSessionManager,
  readMessageId,
  readPersistedMessageId,
  stampClientPromptText,
  stampMessageId,
} = await import("../../../src/session/message-identity");

const PACKAGE_SRC_ROOT = path.resolve(import.meta.dirname, "../../../src");

function makeAssistantMessage(extra: Record<string, unknown> = {}) {
  return {
    role: "assistant",
    content: [{ type: "text", text: "answer" }],
    api: "messages",
    provider: "anthropic",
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
    timestamp: 2000,
    ...extra,
  };
}

function makeToolResultMessage(toolCallId = "tc-1", extra: Record<string, unknown> = {}) {
  return {
    role: "toolResult",
    toolCallId,
    toolName: "read",
    content: [{ type: "text", text: "file contents" }],
    isError: false,
    timestamp: 3000,
    ...extra,
  };
}

function* walkTsFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkTsFiles(full);
    else if (entry.isFile() && entry.name.endsWith(".ts")) yield full;
  }
}

describe("message-identity contract helpers", () => {
  it("reads messageId and ignores empty or whitespace-only values", () => {
    expect(readMessageId({ role: "user", messageId: "id-1" })).toBe("id-1");
    expect(readMessageId({ role: "user", messageId: "" })).toBeUndefined();
    expect(readMessageId({ role: "user", messageId: "   " })).toBeUndefined();
    expect(readMessageId({ role: "user" })).toBeUndefined();
    expect(readMessageId(null)).toBeUndefined();
  });

  it("reads persisted id with precedence messageId ?? clientMessageId ?? entry.id", () => {
    expect(
      readPersistedMessageId({
        id: "entry-1",
        message: { role: "user", messageId: "msg-1", clientMessageId: "client-1" },
      }),
    ).toBe("msg-1");
    expect(
      readPersistedMessageId({
        id: "entry-2",
        message: { role: "user", messageId: "  ", clientMessageId: "client-2" },
      }),
    ).toBe("client-2");
    expect(
      readPersistedMessageId({
        id: "entry-3",
        message: { role: "assistant" },
      }),
    ).toBe("entry-3");
  });

  it("stamps messageId in place when extensible and clones when frozen", () => {
    const mutable = { role: "user", content: "hi" };
    const stamped = stampMessageId(mutable, "id-mutable");
    expect(stamped).toBe(mutable);
    expect(stamped.messageId).toBe("id-mutable");

    const frozen = Object.freeze({ role: "user", content: "hi" });
    const cloned = stampMessageId(frozen, "id-frozen");
    expect(cloned).not.toBe(frozen);
    expect(cloned.messageId).toBe("id-frozen");
    expect(readMessageId(frozen)).toBeUndefined();
  });

  it("stamps clientPromptText in place when extensible and clones when frozen", () => {
    const mutable = { role: "user", content: "expanded" };
    const stamped = stampClientPromptText(mutable, "raw prompt");
    expect(stamped).toBe(mutable);
    expect(stamped.clientPromptText).toBe("raw prompt");

    const frozen = Object.freeze({ role: "user", content: "expanded" });
    const cloned = stampClientPromptText(frozen, "raw prompt");
    expect(cloned).not.toBe(frozen);
    expect(cloned.clientPromptText).toBe("raw prompt");
  });
});

describe("SessionMessageIdentity", () => {
  it("tracks per-turn state and resets all three slots on resetTurn()", () => {
    const identity = new SessionMessageIdentity();

    identity.setPendingPromptUser("u-prompt-1", "display prompt");
    expect(identity.consumePendingPromptUser()).toEqual({
      id: "u-prompt-1",
      clientPromptText: "display prompt",
    });
    expect(identity.consumePendingPromptUser()).toBeNull();

    const assistantId = identity.startAssistant();
    expect(assistantId).toBeTruthy();
    expect(identity.currentAssistantId()).toBe(assistantId);
    expect(identity.takeActiveAssistantId()).toBe(assistantId);
    expect(identity.currentAssistantId()).toBeNull();
    expect(identity.takeActiveAssistantId()).toBeNull();

    const toolId1 = identity.getOrCreateToolResultId("real-tc-1");
    expect(identity.getOrCreateToolResultId("real-tc-1")).toBe(toolId1);
    const toolId2 = identity.getOrCreateToolResultId("real-tc-2");
    expect(toolId2).not.toBe(toolId1);
    expect(identity.takeToolResultId("real-tc-1")).toBe(toolId1);
    expect(identity.takeToolResultId("real-tc-1")).toBeNull();

    // Populate all three slots, then verify resetTurn() clears every single one.
    identity.setPendingPromptUser("u-stale", "stale");
    identity.startAssistant("a-stale");
    identity.getOrCreateToolResultId("tc-stale");

    identity.resetTurn();

    expect(identity.consumePendingPromptUser()).toBeNull();
    expect(identity.currentAssistantId()).toBeNull();
    expect(identity.takeActiveAssistantId()).toBeNull();
    expect(identity.takeToolResultId("tc-stale")).toBeNull();
    expect(identity.takeToolResultId("real-tc-2")).toBeNull();
  });

  it("associates distinct SessionMessageIdentity instances 1:1 per SessionManager", () => {
    const managerA = SessionManager.inMemory("/tmp/a");
    const managerB = SessionManager.inMemory("/tmp/b");

    const idA = attachMessageIdentityGate(managerA);
    const idB = attachMessageIdentityGate(managerB);

    expect(idA).not.toBe(idB);
    expect(getSessionMessageIdentity(managerA)).toBe(idA);
    expect(getSessionMessageIdentity(managerB)).toBe(idB);
    // Idempotent re-attach returns the exact same identity instance.
    expect(attachMessageIdentityGate(managerA)).toBe(idA);
    expect(getSessionMessageIdentity(undefined)).toBeUndefined();
  });
});

describe("attachMessageIdentityGate persistence invariants", () => {
  let tmpDir: string;

  beforeEach(() => {
    trace.events.length = 0;
    tmpDir = mkdtempSync(path.join(tmpdir(), "message-identity-gate-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("assigns a messageId without warning for non-core roles (bashExecution, system, external)", () => {
    const manager = createSessionManager(tmpDir, tmpDir);

    manager.appendMessage({
      role: "system",
      content: "tool set updated",
      timestamp: 1000,
    } as never);
    manager.appendMessage({
      role: "bashExecution",
      command: "ls",
      output: "README.md",
      exitCode: 0,
      cancelled: false,
      truncated: false,
      timestamp: 1001,
    } as never);
    manager.appendMessage(
      Object.freeze({
        role: "customExternal",
        content: "from third-party extension",
        timestamp: 1002,
      }) as never,
    );

    const entries = manager
      .getEntries()
      .filter((e): e is SessionMessageEntry => e.type === "message");
    expect(entries).toHaveLength(3);
    const ids = entries.map((e) => readMessageId(e.message));
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(3);

    const missingWarnings = trace.events.filter(
      (ev) => ev.eventName === "session.message_id_missing_at_persist",
    );
    expect(missingWarnings).toEqual([]);
  });

  it("assigns a messageId and logs session.message_id_missing_at_persist for unstamped user/assistant/toolResult", () => {
    const manager = createSessionManager(tmpDir, tmpDir);

    manager.appendMessage({
      role: "user",
      content: "unstamped user",
      timestamp: 1000,
    } as never);
    manager.appendMessage(makeAssistantMessage({ messageId: "" }) as never);
    manager.appendMessage(makeToolResultMessage("tc-1") as never);

    const entries = manager
      .getEntries()
      .filter((e): e is SessionMessageEntry => e.type === "message");
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(readMessageId(entry.message)).toBeTruthy();
    }

    const warnings = trace.events.filter(
      (ev) => ev.level === "warn" && ev.eventName === "session.message_id_missing_at_persist",
    );
    expect(warnings.map((w) => (w.payload as { role: string }).role)).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
  });

  it("fails fast on duplicate messageId with log.error and does NOT write to memory or JSONL", () => {
    const manager = createSessionManager(tmpDir, tmpDir);

    manager.appendMessage({
      role: "user",
      content: "first prompt",
      timestamp: 1000,
      messageId: "dup-pk-1",
    } as never);

    const sessionFile = manager.getSessionFile()!;
    const beforeLines = readFileSync(sessionFile, "utf8").trim().split("\n");
    const beforeCount = manager.getEntries().length;

    expect(() =>
      manager.appendMessage({
        role: "user",
        content: "duplicate prompt",
        timestamp: 2000,
        messageId: "dup-pk-1",
      } as never),
    ).toThrow(/Duplicate messageId "dup-pk-1"/);

    // Neither in-memory entries nor on-disk JSONL were mutated.
    expect(manager.getEntries()).toHaveLength(beforeCount);
    const afterLines = readFileSync(sessionFile, "utf8").trim().split("\n");
    expect(afterLines).toEqual(beforeLines);

    const errors = trace.events.filter(
      (ev) => ev.level === "error" && ev.eventName === "session.duplicate_message_id_at_persist",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]!.payload).toMatchObject({
      sessionId: manager.getSessionId(),
      role: "user",
      messageId: "dup-pk-1",
    });
  });

  it("opens historical JSONL with duplicate clientMessageIds without failing and seeds messageId ?? clientMessageId ?? entry.id", () => {
    const sessionFile = path.join(tmpDir, "2026-01-01T00-00-00-000Z_hist-session.jsonl");
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "hist-session",
        timestamp: "2026-01-01T00:00:00.000Z",
        cwd: tmpDir,
      }),
      // Historical message with clientMessageId only
      JSON.stringify({
        type: "message",
        id: "e1",
        parentId: null,
        timestamp: "2026-01-01T00:00:01.000Z",
        message: { role: "user", content: "original question", timestamp: 1000, clientMessageId: "legacy-dup" },
      }),
      // Historical Message Edit that reused the exact same clientMessageId on a second branch
      JSON.stringify({
        type: "message",
        id: "e2",
        parentId: null,
        timestamp: "2026-01-01T00:00:02.000Z",
        message: { role: "user", content: "edited question", timestamp: 2000, clientMessageId: "legacy-dup" },
      }),
      // Historical assistant message with neither messageId nor clientMessageId (PK falls back to entry.id)
      JSON.stringify({
        type: "message",
        id: "e3",
        parentId: "e2",
        timestamp: "2026-01-01T00:00:03.000Z",
        message: makeAssistantMessage({ timestamp: 3000 }),
      }),
      // Modern message with explicit messageId
      JSON.stringify({
        type: "message",
        id: "e4",
        parentId: "e3",
        timestamp: "2026-01-01T00:00:04.000Z",
        message: { role: "user", content: "new message", timestamp: 4000, messageId: "modern-pk-4" },
      }),
    ];
    writeFileSync(sessionFile, `${lines.join("\n")}\n`, "utf8");

    const opened = openSessionManager(sessionFile, tmpDir);
    expect(getSessionMessageIdentity(opened)).toBeInstanceOf(SessionMessageIdentity);

    const entries = opened
      .getEntries()
      .filter((e): e is SessionMessageEntry => e.type === "message");
    expect(entries.map((e) => readPersistedMessageId(e))).toEqual([
      "legacy-dup",
      "legacy-dup",
      "e3",
      "modern-pk-4",
    ]);

    // Any new write colliding with a seeded legacy or modern id must fail fast.
    expect(() =>
      opened.appendMessage({
        role: "user",
        content: "collide legacy",
        timestamp: 5000,
        messageId: "legacy-dup",
      } as never),
    ).toThrow(/Duplicate messageId "legacy-dup"/);
    expect(() =>
      opened.appendMessage({
        role: "user",
        content: "collide entry.id",
        timestamp: 5001,
        messageId: "e3",
      } as never),
    ).toThrow(/Duplicate messageId "e3"/);
    expect(() =>
      opened.appendMessage({
        role: "user",
        content: "collide modern",
        timestamp: 5002,
        messageId: "modern-pk-4",
      } as never),
    ).toThrow(/Duplicate messageId "modern-pk-4"/);

    // A fresh messageId appends cleanly.
    opened.appendMessage({
      role: "user",
      content: "fresh follow-up",
      timestamp: 5003,
      messageId: "fresh-pk-5",
    } as never);
    const reloaded = openSessionManager(sessionFile, tmpDir);
    const reloadedIds = reloaded
      .getEntries()
      .filter((e): e is SessionMessageEntry => e.type === "message")
      .map((e) => readPersistedMessageId(e));
    expect(reloadedIds).toContain("fresh-pk-5");
  });

  it("keeps SessionManager.create and SessionManager.open centralized in src/session/message-identity.ts", () => {
    const directSites: string[] = [];
    for (const file of walkTsFiles(PACKAGE_SRC_ROOT)) {
      const rel = path.relative(PACKAGE_SRC_ROOT, file);
      if (rel === path.join("session", "message-identity.ts")) continue;
      const source = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      if (/\bSessionManager\.(create|open)\s*\(/.test(source)) {
        directSites.push(rel);
      }
    }
    expect(directSites).toEqual([]);
  });
});
