import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  TURN_FILES_CUSTOM_TYPE,
  collectBranchMessageIds,
  countBranchMessages,
  findSubagentSessionIdInBranch,
  findUserEntryById,
  projectBranchTranscript,
} from "../../src/agui/branch-transcript-projector";
import { reasoningMessageId } from "../../src/agui/message-ids";
import { openSessionManager } from "../../src/session/message-identity";

const user = (
  timestamp: number,
  text: string,
  extra: { messageId?: string; clientMessageId?: string; clientPromptText?: string } = {},
) =>
  ({
    role: "user",
    content: text,
    timestamp,
    ...extra,
  }) as never;

const assistant = (
  timestamp: number,
  text: string,
  extra: { messageId?: string; thinking?: string } = {},
) =>
  ({
    role: "assistant",
    content: [
      ...(extra.thinking ? [{ type: "thinking", thinking: extra.thinking }] : []),
      { type: "text", text },
    ],
    timestamp,
    ...(extra.messageId ? { messageId: extra.messageId } : {}),
  }) as never;

const toolResult = (
  toolCallId: string,
  timestamp: number,
  extra: { messageId?: string; details?: Record<string, unknown> } = {},
) =>
  ({
    role: "toolResult",
    toolCallId,
    content: [{ type: "text", text: `result of ${toolCallId}` }],
    timestamp,
    ...(extra.messageId ? { messageId: extra.messageId } : {}),
    ...(extra.details ? { details: extra.details } : {}),
  }) as never;

/**
 * Build a session whose history has already been compacted: two old turns
 * (with persisted `turn_files` on the first assistant), a compaction entry
 * summarizing them, and the kept tail still on the active path.
 */
function createCompactedSession() {
  const manager = SessionManager.inMemory("/tmp/branch-projector-project");
  const u1EntryId = manager.appendMessage(
    user(1000, "old question 1", { messageId: "pk-user-1" }),
  );
  manager.appendMessage(
    assistant(1001, "old answer 1", {
      messageId: "pk-asst-1",
      thinking: "pre-compaction thought",
    }),
  );
  manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
    runId: "run-1",
    assistantMessageId: "pk-asst-1",
    files: [{ path: "src/old.ts", status: "modified" }],
  });
  const u2EntryId = manager.appendMessage(
    user(2000, "old question 2", { messageId: "pk-user-2" }),
  );
  manager.appendMessage(
    assistant(2001, "old answer 2", { messageId: "pk-asst-2" }),
  );
  const firstKeptEntryId = manager.appendMessage(
    assistant(3000, "kept answer 3", { messageId: "pk-asst-3" }),
  );
  manager.appendMessage(
    toolResult("call-3", 3001, {
      messageId: "pk-tool-3",
      details: { subSessionId: "sub-pre-compaction" },
    }),
  );
  const u4EntryId = manager.appendMessage(
    user(4000, "recent question 4", { messageId: "pk-user-4" }),
  );

  manager.appendCompaction("summary of turns 1-2", firstKeptEntryId, 50000);

  const session = {
    get messages() {
      return manager.buildSessionContext().messages as unknown[];
    },
    sessionManager: manager,
  };
  return { manager, session, firstKeptEntryId, u1EntryId, u2EntryId, u4EntryId };
}

describe("BranchTranscriptProjector", () => {
  it("traverses sessionManager.getBranch() once in root -> leaf order and projects messages, userEntriesById, and turnFiles", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-single-pass");
    const u1EntryId = manager.appendMessage(
      user(1000, "first prompt", { messageId: "pk-u1" }),
    );
    const a1EntryId = manager.appendMessage(
      assistant(1001, "first answer", { messageId: "pk-a1", thinking: "step 1" }),
    );
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      runId: "r1",
      assistantMessageId: "pk-a1",
      files: [
        { path: "src/a.ts", status: "modified" },
        { path: "src/b.ts", status: "added" },
      ],
    });
    const u2EntryId = manager.appendMessage(
      user(2000, "second prompt", { messageId: "pk-u2" }),
    );

    const getBranchSpy = vi.spyOn(manager, "getBranch");
    const projection = projectBranchTranscript({ messages: [], sessionManager: manager });

    expect(getBranchSpy).toHaveBeenCalledTimes(1);
    expect(projection.messages).toEqual([
      { id: "pk-u1", role: "user", content: "first prompt" },
      { id: reasoningMessageId("pk-a1"), role: "reasoning", content: "step 1" },
      { id: "pk-a1", role: "assistant", content: "first answer" },
      { id: "pk-u2", role: "user", content: "second prompt" },
    ]);
    expect(projection.userEntriesById.get("pk-u1")).toEqual({
      entryId: u1EntryId,
      parentId: null,
    });
    // The parent of u2 is the custom("turn_files") entry appended after a1.
    const u2ParentId = manager.getEntry(u2EntryId)?.parentId ?? null;
    expect(u2ParentId).not.toBe(a1EntryId);
    expect(projection.userEntriesById.get("pk-u2")).toEqual({
      entryId: u2EntryId,
      parentId: u2ParentId,
    });
    expect(projection.userEntriesById.size).toBe(2);
    expect(projection.turnFiles).toEqual({
      "pk-a1": [
        { path: "src/a.ts", status: "modified" },
        { path: "src/b.ts", status: "added" },
      ],
    });
  });

  it("ignores Pi 1.10+ persisted role: system entries cleanly without affecting messages or userEntriesById", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-system");
    manager.appendMessage({
      role: "system",
      content: "",
      sections: { tools: "updated tool declarations" },
      timestamp: 900,
    } as never);
    const u1EntryId = manager.appendMessage(
      user(1000, "hello", { messageId: "pk-user-1" }),
    );
    manager.appendMessage({
      role: "system",
      content: "",
      sections: { model: "switched model" },
      timestamp: 1000,
    } as never);
    manager.appendMessage(
      assistant(1001, "hi there", { messageId: "pk-asst-1" }),
    );

    const projection = projectBranchTranscript({ messages: [], sessionManager: manager });
    expect(projection.messages).toEqual([
      { id: "pk-user-1", role: "user", content: "hello" },
      { id: "pk-asst-1", role: "assistant", content: "hi there" },
    ]);
    expect(Array.from(projection.userEntriesById.keys())).toEqual(["pk-user-1"]);
    expect(findUserEntryById(manager, "pk-user-1")?.entryId).toBe(u1EntryId);
  });

  it("drops custom(turn_files) entries and messages left on an abandoned branch after rewinding", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-abandoned");
    manager.appendMessage(user(1000, "kept question", { messageId: "pk-u1" }));
    const keptAssistantEntry = manager.appendMessage(
      assistant(1001, "kept answer", { messageId: "pk-a1" }),
    );
    const keptFilesEntry = manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      runId: "run-1",
      assistantMessageId: "pk-a1",
      files: [{ path: "src/kept.ts", status: "modified" }],
    });
    manager.appendMessage(user(2000, "abandoned question", { messageId: "pk-u2-old" }));
    manager.appendMessage(assistant(2001, "abandoned answer", { messageId: "pk-a2-old" }));
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      runId: "run-2-old",
      assistantMessageId: "pk-a2-old",
      files: [{ path: "src/abandoned.ts", status: "added" }],
    });

    // Simulate Message Edit rewind to before "abandoned question" (leaf -> keptFilesEntry).
    expect(keptAssistantEntry).toBeTruthy();
    manager.branch(keptFilesEntry);
    manager.appendMessage(user(3000, "edited question", { messageId: "pk-u2-new" }));
    manager.appendMessage(assistant(3001, "edited answer", { messageId: "pk-a2-new" }));
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      runId: "run-2-new",
      assistantMessageId: "pk-a2-new",
      files: [{ path: "src/new.ts", status: "untracked" }],
    });

    const projection = projectBranchTranscript({ messages: [], sessionManager: manager });
    expect(projection.messages.map((m) => `${m.role}:${m.id}`)).toEqual([
      "user:pk-u1",
      "assistant:pk-a1",
      "user:pk-u2-new",
      "assistant:pk-a2-new",
    ]);
    expect(projection.turnFiles).toEqual({
      "pk-a1": [{ path: "src/kept.ts", status: "modified" }],
      "pk-a2-new": [{ path: "src/new.ts", status: "untracked" }],
    });
    expect(projection.turnFiles["pk-a2-old"]).toBeUndefined();
    expect(findUserEntryById(manager, "pk-u2-old")).toBeUndefined();
    expect(findUserEntryById(manager, "pk-u2-new")).toBeDefined();
  });

  it("ignores malformed custom(turn_files) entries and unrelated custom types", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-malformed");
    manager.appendMessage(assistant(1000, "done", { messageId: "pk-a1" }));
    manager.appendCustomEntry("unrelated_custom", { assistantMessageId: "pk-a1", files: [{ path: "x.ts", status: "modified" }] });
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, null);
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, { assistantMessageId: "", files: [{ path: "x.ts", status: "modified" }] });
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      assistantMessageId: "pk-a1",
      files: [
        { path: "valid.ts", status: "deleted" },
        { path: "", status: "modified" },
        { path: "bad-status.ts", status: "bogus" },
        null,
      ],
    });

    const projection = projectBranchTranscript({ messages: [], sessionManager: manager });
    expect(projection.turnFiles).toEqual({
      "pk-a1": [{ path: "valid.ts", status: "deleted" }],
    });
  });

  it("falls back to session.messages when no sessionManager is attached", () => {
    const session = {
      messages: [
        { role: "user", content: "hello", timestamp: 123, messageId: "pk-mock-1" },
        { role: "assistant", content: [{ type: "text", text: "world" }], timestamp: 124 },
      ],
    };

    const projection = projectBranchTranscript(session);
    expect(projection.messages).toEqual([
      { id: "pk-mock-1", role: "user", content: "hello" },
      { id: "message-1", role: "assistant", content: "world" },
    ]);
    expect(projection.userEntriesById.size).toBe(0);
    expect(projection.turnFiles).toEqual({});
  });

  it("marks projected tool messages with isError only when the persisted toolResult failed", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-is-error");
    manager.appendMessage(assistant(1000, "done", { messageId: "pk-a1" }));
    manager.appendMessage({
      role: "toolResult",
      toolCallId: "call-ok",
      content: [{ type: "text", text: "ok" }],
      timestamp: 1001,
      messageId: "pk-tool-ok",
    } as never);
    manager.appendMessage({
      role: "toolResult",
      toolCallId: "call-err",
      content: [{ type: "text", text: "failed" }],
      isError: true,
      timestamp: 1002,
      messageId: "pk-tool-err",
    } as never);

    const projection = projectBranchTranscript({ messages: [], sessionManager: manager });
    const ok = projection.messages.find((m) => m.id === "pk-tool-ok");
    const err = projection.messages.find((m) => m.id === "pk-tool-err");
    expect(ok).not.toHaveProperty("isError");
    expect(err).toMatchObject({ role: "tool", toolCallId: "call-err", isError: true });
  });

  it("countBranchMessages counts only message entries on the active branch", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-count");
    manager.appendMessage(user(1000, "q1", { messageId: "u1" }));
    manager.appendMessage(assistant(1001, "a1", { messageId: "a1" }));
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      assistantMessageId: "a1",
      files: [{ path: "a.ts", status: "modified" }],
    });

    expect(countBranchMessages(manager)).toBe(2);
  });

  it("findUserEntryById resolves targets with attached files without base64-encoding attachments", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-no-base64");
    const entryId = manager.appendMessage(
      user(
        1000,
        '<attached_file name="notes.md" mime="text/markdown">hello attachment</attached_file>\nplease read',
        { messageId: "pk-user-attached" },
      ),
    );

    const bufferFromSpy = vi.spyOn(Buffer, "from");
    try {
      const target = findUserEntryById(manager, "pk-user-attached");
      expect(target).toEqual({ entryId, parentId: null });
      expect(bufferFromSpy).not.toHaveBeenCalled();
    } finally {
      bufferFromSpy.mockRestore();
    }
  });

  it("findSubagentSessionIdInBranch reads details.subSessionId on the active branch and ignores abandoned branches", () => {
    const manager = SessionManager.inMemory("/tmp/branch-projector-subagent");
    const u1 = manager.appendMessage(user(1000, "delegate", { messageId: "u1" }));
    manager.appendMessage(
      toolResult("tc-abandoned", 1001, {
        messageId: "tr-old",
        details: { subSessionId: "sub-abandoned" },
      }),
    );
    manager.branch(u1);
    manager.appendMessage(
      toolResult("tc-active", 2001, {
        messageId: "tr-new",
        details: { subSessionId: "sub-active" },
      }),
    );

    const session = { messages: [], sessionManager: manager };
    expect(findSubagentSessionIdInBranch(session, "tc-active")).toBe("sub-active");
    expect(findSubagentSessionIdInBranch(session, "tc-abandoned")).toBeUndefined();
  });
});

describe("Compaction boundary preservation", () => {
  it("preserves pre-compaction messages and turn_files on the active branch", () => {
    const { manager, session, firstKeptEntryId } = createCompactedSession();

    // Sanity check: Pi's LLM context collapsed turns 1-2 into compactionSummary.
    const context = session.messages as Array<{ role: string }>;
    expect(context.some((m) => m.role === "compactionSummary")).toBe(true);
    expect(context.filter((m) => m.role === "user")).toHaveLength(1);
    expect(firstKeptEntryId).toBeTruthy();

    // BranchTranscriptProjector keeps every pre-compaction message and turn_files.
    const projection = projectBranchTranscript(session);
    expect(projection.messages.map((m: { role: string; id: string }) => `${m.role}:${m.id}`)).toEqual([
      "user:pk-user-1",
      "reasoning:pk-asst-1-reason",
      "assistant:pk-asst-1",
      "user:pk-user-2",
      "assistant:pk-asst-2",
      "assistant:pk-asst-3",
      "tool:pk-tool-3",
      "user:pk-user-4",
    ]);
    expect(projection.turnFiles).toEqual({
      "pk-asst-1": [{ path: "src/old.ts", status: "modified" }],
    });
    expect(findSubagentSessionIdInBranch(session, "call-3")).toBe("sub-pre-compaction");
    expect(findUserEntryById(manager, "pk-user-1")).toBeDefined();
  });

  it("findUserEntryById resolves pre-compaction user messages (mid-branch and root)", () => {
    const { manager, u1EntryId, u2EntryId } = createCompactedSession();

    const midTarget = findUserEntryById(manager, "pk-user-2");
    expect(midTarget).toBeDefined();
    expect(midTarget!.entryId).toBe(u2EntryId);
    expect(midTarget!.parentId).not.toBeNull();

    // Rewinding to midTarget's parent drops the compaction entry and restores raw turn 1.
    manager.branch(midTarget!.parentId!);
    const context = manager.buildSessionContext().messages as Array<{
      role: string;
      content?: unknown;
    }>;
    expect(context.some((m) => m.role === "compactionSummary")).toBe(false);
    expect(context.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
      "old question 1",
    ]);

    const rootTarget = findUserEntryById(manager, "pk-user-1");
    expect(rootTarget).toEqual({ entryId: u1EntryId, parentId: null });
    manager.resetLeaf();
    expect(manager.buildSessionContext().messages).toEqual([]);
  });
});

describe("Historical JSONL compatibility (pre-messageId sessions on disk)", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "branch-projector-legacy-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("opens a historical JSONL without messageId (including duplicate clientMessageId from old Message Edits) and reads clientMessageId ?? entry.id stably", () => {
    const sessionFile = join(tempDir, "2026-01-01T00-00-00-000Z_legacy-session.jsonl");
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "legacy-session",
        timestamp: "2026-01-01T00:00:00.000Z",
        cwd: tempDir,
      }),
      // Turn 1: historical user with clientMessageId, assistant & toolResult without any id.
      JSON.stringify({
        type: "message",
        id: "ent-u1",
        parentId: null,
        timestamp: "2026-01-01T00:00:01.000Z",
        message: {
          role: "user",
          content: "first historical prompt",
          timestamp: 1000,
          clientMessageId: "legacy-client-1",
        },
      }),
      JSON.stringify({
        type: "message",
        id: "ent-a1",
        parentId: "ent-u1",
        timestamp: "2026-01-01T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "legacy thought" },
            { type: "text", text: "first historical answer" },
          ],
          timestamp: 1001,
        },
      }),
      JSON.stringify({
        type: "message",
        id: "ent-t1",
        parentId: "ent-a1",
        timestamp: "2026-01-01T00:00:03.000Z",
        message: {
          role: "toolResult",
          toolCallId: "call_legacy_1",
          content: [{ type: "text", text: "ok" }],
          timestamp: 1002,
        },
      }),
      // Abandoned branch from a pre-ADR-0019 Message Edit (same clientMessageId as active branch!).
      JSON.stringify({
        type: "message",
        id: "ent-u2-abandoned",
        parentId: "ent-t1",
        timestamp: "2026-01-01T00:00:04.000Z",
        message: {
          role: "user",
          content: "before edit",
          timestamp: 2000,
          clientMessageId: "legacy-dup-client-id",
        },
      }),
      JSON.stringify({
        type: "message",
        id: "ent-a2-abandoned",
        parentId: "ent-u2-abandoned",
        timestamp: "2026-01-01T00:00:05.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "abandoned reply" }],
          timestamp: 2001,
        },
      }),
      // Active branch after old Message Edit reusing `legacy-dup-client-id`, plus a bare queued user.
      JSON.stringify({
        type: "message",
        id: "ent-u2-active",
        parentId: "ent-t1",
        timestamp: "2026-01-01T00:00:06.000Z",
        message: {
          role: "user",
          content: "after edit",
          timestamp: 2000,
          clientMessageId: "legacy-dup-client-id",
        },
      }),
      JSON.stringify({
        type: "message",
        id: "ent-u3-bare",
        parentId: "ent-u2-active",
        timestamp: "2026-01-01T00:00:07.000Z",
        message: {
          role: "user",
          content: "queued user without clientMessageId",
          timestamp: 2000,
        },
      }),
    ];
    writeFileSync(sessionFile, `${lines.join("\n")}\n`, "utf8");

    // Must open and seed the DB gate without throwing on the historical duplicate clientMessageId.
    const manager = openSessionManager(sessionFile, tempDir);

    const firstPass = projectBranchTranscript({ messages: [], sessionManager: manager });
    const secondPass = projectBranchTranscript({ messages: [], sessionManager: manager });

    // Stable across repeated reads with zero regeneration or timestamp derivation.
    expect(firstPass.messages).toEqual(secondPass.messages);
    expect(firstPass.messages).toEqual([
      { id: "legacy-client-1", role: "user", content: "first historical prompt" },
      { id: "ent-a1-reason", role: "reasoning", content: "legacy thought" },
      { id: "ent-a1", role: "assistant", content: "first historical answer" },
      { id: "ent-t1", role: "tool", toolCallId: "call_legacy_1", content: "ok" },
      { id: "legacy-dup-client-id", role: "user", content: "after edit" },
      { id: "ent-u3-bare", role: "user", content: "queued user without clientMessageId" },
    ]);

    // findUserEntryById resolves the active-branch entry (never the abandoned duplicate)
    // and supports bare historical entries by their persisted entry.id.
    expect(findUserEntryById(manager, "legacy-client-1")).toEqual({
      entryId: "ent-u1",
      parentId: null,
    });
    expect(findUserEntryById(manager, "legacy-dup-client-id")).toEqual({
      entryId: "ent-u2-active",
      parentId: "ent-t1",
    });
    expect(findUserEntryById(manager, "ent-u3-bare")).toEqual({
      entryId: "ent-u3-bare",
      parentId: "ent-u2-active",
    });
    // Old derived timestamp / toolCallId ids are never accepted.
    expect(findUserEntryById(manager, "u-2000")).toBeUndefined();
  });
});

describe("collectBranchMessageIds & sole getBranch() ownership", () => {
  it("collects persisted message ids from the active branch and returns undefined without a sessionManager", () => {
    expect(collectBranchMessageIds({ messages: [] })).toBeUndefined();

    const manager = SessionManager.inMemory("/tmp/collect-ids-test");
    manager.appendMessage(user(1000, "hello", { messageId: "pk-u1" }));
    manager.appendMessage(assistant(1001, "world", { messageId: "pk-a1" }));
    manager.appendCustomEntry(TURN_FILES_CUSTOM_TYPE, {
      assistantMessageId: "pk-a1",
      files: [{ path: "a.ts", status: "modified" }],
    });

    const ids = collectBranchMessageIds({ messages: [], sessionManager: manager });
    expect(ids).toEqual(new Set(["pk-u1", "pk-a1"]));
  });

  it("no other production module under src/ calls sessionManager.getBranch() directly", () => {
    const srcRoot = resolve(__dirname, "../../src");
    const offenders: string[] = [];

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
          continue;
        }
        if (!entry.name.endsWith(".ts")) continue;
        if (fullPath.endsWith("/agui/branch-transcript-projector.ts")) continue;
        const source = readFileSync(fullPath, "utf8");
        if (/\.getBranch\s*\(/.test(source)) {
          offenders.push(fullPath.slice(srcRoot.length + 1));
        }
      }
    };
    walk(srcRoot);

    expect(offenders).toEqual([]);
  });
});
