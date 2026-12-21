import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionEventLog } from "../../../src/agui/event-log";
import {
  AguiEventType as EventType,
  isFilesChangedCustom,
  type AguiEvent,
} from "../../../src/agui/agui-event";
import {
  TURN_FILES_CUSTOM_TYPE,
  findUserEntryById,
  projectBranchTranscript,
} from "../../../src/agui/branch-transcript-projector";
import {
  attachMessageIdentityGate,
  openSessionManager,
  readPersistedMessageId,
} from "../../../src/session/message-identity";
import { SessionRegistry } from "../../../src/session/session-registry";
import { SessionQueries } from "../../../src/session/session-queries";
import { startTurnCollector } from "../../../src/session/turn-collector";
import { captureGitFileState } from "../../../src/session/turn-git-state";
import { clearInheritedGitRepositoryEnv } from "../../helpers/git-env";

type Listener = (event: unknown) => void;

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "initial\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
}

interface DrivenSession {
  session: {
    messages: unknown[];
    isStreaming: boolean;
    sessionManager: SessionManager;
    subscribe: (listener: Listener) => () => void;
    prompt: (text: string, options?: unknown) => Promise<void>;
    getSteeringMessages: () => string[];
    getFollowUpMessages: () => string[];
  };
  emit: (event: unknown) => void;
  setPromptImpl: (impl: () => Promise<void>) => void;
}

function createDrivenSession(manager: SessionManager): DrivenSession {
  const listeners = new Set<Listener>();
  let promptImpl: () => Promise<void> = async () => {};
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  const session = {
    messages: [] as unknown[],
    isStreaming: false,
    sessionManager: manager,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async prompt() {
      await promptImpl();
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
  };
  return {
    session,
    emit,
    setPromptImpl(impl) {
      promptImpl = impl;
    },
  };
}

describe("turn-files persistence in Pi session & SessionSnapshot (ticket 06)", () => {
  let rootDir: string;
  let projectDir: string;
  let sessionsDir: string;
  let registry: SessionRegistry;
  let queries: SessionQueries;
  let restoreGitEnv: (() => void) | undefined;

  beforeEach(() => {
    restoreGitEnv = clearInheritedGitRepositoryEnv();
    rootDir = mkdtempSync(join(tmpdir(), "turn-files-persist-"));
    projectDir = join(rootDir, "demo");
    sessionsDir = join(rootDir, "sessions");
    execFileSync("mkdir", ["-p", projectDir, sessionsDir]);
    initGitRepo(projectDir);
    registry = new SessionRegistry(undefined, { projectsRoot: rootDir });
    queries = new SessionQueries(registry);
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
    restoreGitEnv?.();
    restoreGitEnv = undefined;
  });

  function registerSession(sessionId: string, manager: SessionManager) {
    const driven = createDrivenSession(manager);
    const eventLog = new SessionEventLog();
    const entry = {
      sessionId,
      project: "demo",
      runtime: { session: driven.session } as never,
      eventLog,
    };
    registry.set(sessionId, entry);
    return { driven, entry, eventLog };
  }

  async function runTurn(
    entry: ReturnType<typeof registerSession>["entry"],
    driven: DrivenSession,
    runId: string,
    promptText: string,
    impl: (emit: (event: unknown) => void, manager: SessionManager) => Promise<void>,
  ) {
    const manager = driven.session.sessionManager;
    const baseline = await captureGitFileState(projectDir);
    driven.setPromptImpl(() => impl(driven.emit, manager));
    const collector = startTurnCollector({
      entry,
      runId,
      prompt: promptText,
      messages: [{ id: `optimistic-${runId}`, role: "user", content: promptText }],
      emitMessagesSnapshot: true,
      expandPrompt: false,
      turnBaseline: baseline,
      projectsRoot: rootDir,
    });
    return collector.finished;
  }

  it("anchors turn-files to the last renderable assistant across multi-assistant turns and reloads from disk", async () => {
    const manager = SessionManager.create(projectDir, sessionsDir);
    attachMessageIdentityGate(manager);
    const { driven, entry, eventLog } = registerSession("s-multi", manager);

    const outcome = await runTurn(
      entry,
      driven,
      "run-1",
      "edit a.ts",
      async (emit, sm) => {
        emit({ type: "agent_start" });
        const userMsg = {
          role: "user" as const,
          content: "edit a.ts",
          timestamp: 1000,
          messageId: "u-turn-1",
        };
        sm.appendMessage(userMsg as never);
        emit({ type: "message_end", message: userMsg });

        // First assistant invokes a tool that modifies the workspace.
        const a1 = {
          role: "assistant" as const,
          content: [{ type: "toolCall", id: "tc-1", name: "write", arguments: { path: "a.ts" } }],
          timestamp: 1001,
          messageId: "a-turn-1-step-1",
        };
        emit({ type: "message_start", message: a1 });
        sm.appendMessage(a1 as never);
        emit({ type: "message_end", message: a1 });
        writeFileSync(join(projectDir, "a.ts"), "export const a = 1;\n");

        // Second assistant produces the final user-facing text.
        const a2 = {
          role: "assistant" as const,
          content: [{ type: "text", text: "Created a.ts." }],
          timestamp: 1002,
          messageId: "a-turn-1-step-2",
        };
        emit({ type: "message_start", message: a2 });
        emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "Created a.ts." },
        });
        sm.appendMessage(a2 as never);
        emit({ type: "message_end", message: a2 });
        emit({ type: "agent_end", willRetry: false, messages: [userMsg, a1, a2] });
      },
    );

    expect(outcome).toEqual({ status: "complete" });

    // Live FILES_CHANGED_EVENT carries the last renderable assistantMessageId.
    const filesEvents = eventLog
      .readAfter(0)
      .map((l) => l.event)
      .filter(isFilesChangedCustom);
    expect(filesEvents).toHaveLength(1);
    expect(filesEvents[0]!.value).toEqual({
      runId: "run-1",
      assistantMessageId: "a-turn-1-step-2",
      files: [{ path: "a.ts", status: "untracked" }],
    });

    // Live SessionSnapshot exposes JSON-serializable turnFiles keyed by a-turn-1-step-2.
    const snapshot = await queries.getSessionSnapshot("s-multi");
    expect(snapshot.turnFiles).toEqual({
      "a-turn-1-step-2": [{ path: "a.ts", status: "untracked" }],
    });

    // Disk reload preserves custom("turn_files") and projects the exact same anchor.
    const sessionFile = manager.getSessionFile();
    expect(sessionFile).toBeTruthy();
    const reopened = openSessionManager(sessionFile!, sessionsDir);
    const reloaded = projectBranchTranscript({
      messages: [],
      sessionManager: reopened as never,
    });
    expect(reloaded.turnFiles).toEqual({
      "a-turn-1-step-2": [{ path: "a.ts", status: "untracked" }],
    });
  });

  it("anchors to the last renderable assistant when a later assistant fails empty after editing files", async () => {
    const manager = SessionManager.inMemory(projectDir);
    attachMessageIdentityGate(manager);
    const { driven, entry, eventLog } = registerSession("s-err-after-edit", manager);

    const outcome = await runTurn(
      entry,
      driven,
      "run-err-after-edit",
      "edit then fail",
      async (emit, sm) => {
        emit({ type: "agent_start" });
        const userMsg = {
          role: "user" as const,
          content: "edit then fail",
          timestamp: 1000,
          messageId: "u-err-1",
        };
        sm.appendMessage(userMsg as never);
        emit({ type: "message_end", message: userMsg });

        const a1 = {
          role: "assistant" as const,
          content: [{ type: "toolCall", id: "tc-edit", name: "edit", arguments: { path: "README.md" } }],
          timestamp: 1001,
          messageId: "a-renderable-tool",
        };
        emit({ type: "message_start", message: a1 });
        sm.appendMessage(a1 as never);
        emit({ type: "message_end", message: a1 });
        writeFileSync(join(projectDir, "README.md"), "updated before failure\n");

        // Second assistant errors with empty content (invisible in buildConversationBlocks).
        const a2Empty = {
          role: "assistant" as const,
          content: [],
          stopReason: "error",
          errorMessage: "upstream 500",
          timestamp: 1002,
          messageId: "a-empty-error",
        };
        emit({ type: "message_start", message: a2Empty });
        sm.appendMessage(a2Empty as never);
        emit({ type: "message_end", message: a2Empty });
        emit({ type: "agent_end", willRetry: false, messages: [userMsg, a1, a2Empty] });
      },
    );

    expect(outcome).toEqual({ status: "complete" });
    const events = eventLog.readAfter(0).map((l) => l.event);
    expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);

    const filesEvents = events.filter(isFilesChangedCustom);
    expect(filesEvents).toHaveLength(1);
    expect(filesEvents[0]!.value.assistantMessageId).toBe("a-renderable-tool");
    expect(filesEvents[0]!.value.files).toEqual([
      { path: "README.md", status: "modified" },
    ]);

    const snapshot = await queries.getSessionSnapshot("s-err-after-edit");
    expect(snapshot.turnFiles).toEqual({
      "a-renderable-tool": [{ path: "README.md", status: "modified" }],
    });
    expect(snapshot.turnFiles?.["a-empty-error"]).toBeUndefined();
  });

  it("does not persist or emit turn-files when a failed turn produced no renderable assistant (never contaminates previous turn)", async () => {
    const manager = SessionManager.inMemory(projectDir);
    attachMessageIdentityGate(manager);
    const { driven, entry, eventLog } = registerSession("s-no-assistant", manager);

    // Turn 1: healthy turn touching README.md.
    await runTurn(entry, driven, "run-1", "turn 1", async (emit, sm) => {
      emit({ type: "agent_start" });
      const u1 = { role: "user" as const, content: "turn 1", timestamp: 1000, messageId: "u-prev" };
      sm.appendMessage(u1 as never);
      emit({ type: "message_end", message: u1 });
      writeFileSync(join(projectDir, "README.md"), "turn 1 edit\n");
      const a1 = {
        role: "assistant" as const,
        content: [{ type: "text", text: "Turn 1 done" }],
        timestamp: 1001,
        messageId: "a-prev",
      };
      emit({ type: "message_start", message: a1 });
      sm.appendMessage(a1 as never);
      emit({ type: "message_end", message: a1 });
      emit({ type: "agent_end", willRetry: false, messages: [u1, a1] });
    });

    const seqAfterTurn1 = eventLog.lastSeq;

    // Turn 2: workspace file changes externally / before failure, and only an empty error assistant arrives.
    await runTurn(entry, driven, "run-2", "turn 2 fails", async (emit, sm) => {
      emit({ type: "agent_start" });
      const u2 = { role: "user" as const, content: "turn 2 fails", timestamp: 2000, messageId: "u-fail" };
      sm.appendMessage(u2 as never);
      emit({ type: "message_end", message: u2 });
      writeFileSync(join(projectDir, "stray.txt"), "unanchored\n");
      const a2Empty = {
        role: "assistant" as const,
        content: [{ type: "text", text: "   " }],
        stopReason: "error",
        errorMessage: "provider down",
        timestamp: 2001,
        messageId: "a-fail-empty",
      };
      emit({ type: "message_start", message: a2Empty });
      sm.appendMessage(a2Empty as never);
      emit({ type: "message_end", message: a2Empty });
      emit({ type: "agent_end", willRetry: false, messages: [u2, a2Empty] });
    });

    const turn2Events = eventLog.readAfter(seqAfterTurn1).map((l) => l.event);
    expect(turn2Events.filter(isFilesChangedCustom)).toHaveLength(0);
    expect(turn2Events.at(-1)?.type).toBe(EventType.RUN_ERROR);

    // Turn 1's turnFiles are intact and Turn 2 wrote no custom("turn_files") entry.
    const snapshot = await queries.getSessionSnapshot("s-no-assistant");
    expect(snapshot.turnFiles).toEqual({
      "a-prev": [{ path: "README.md", status: "modified" }],
    });
    const customTurnFiles = manager
      .getBranch()
      .filter((e) => e.type === "custom" && e.customType === TURN_FILES_CUSTOM_TYPE);
    expect(customTurnFiles).toHaveLength(1);
  });

  it("anchors turn-files to a thinking-only renderable assistant message", async () => {
    const manager = SessionManager.inMemory(projectDir);
    attachMessageIdentityGate(manager);
    const { driven, entry, eventLog } = registerSession("s-thinking-only", manager);

    await runTurn(entry, driven, "run-think", "think and edit", async (emit, sm) => {
      emit({ type: "agent_start" });
      const u1 = { role: "user" as const, content: "think and edit", timestamp: 1000, messageId: "u-t1" };
      sm.appendMessage(u1 as never);
      emit({ type: "message_end", message: u1 });
      writeFileSync(join(projectDir, "notes.md"), "thoughtful edit\n");
      const a1 = {
        role: "assistant" as const,
        content: [{ type: "thinking", thinking: "Silently analyzed and applied." }],
        timestamp: 1001,
        messageId: "a-thinking-only",
      };
      emit({ type: "message_start", message: a1 });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", delta: "Silently analyzed and applied." },
      });
      sm.appendMessage(a1 as never);
      emit({ type: "message_end", message: a1 });
      emit({ type: "agent_end", willRetry: false, messages: [u1, a1] });
    });

    const filesEvents = eventLog.readAfter(0).map((l) => l.event).filter(isFilesChangedCustom);
    expect(filesEvents).toHaveLength(1);
    expect(filesEvents[0]!.value.assistantMessageId).toBe("a-thinking-only");

    const snapshot = await queries.getSessionSnapshot("s-thinking-only");
    expect(snapshot.turnFiles).toEqual({
      "a-thinking-only": [{ path: "notes.md", status: "untracked" }],
    });
  });

  it("survives compaction and drops abandoned branch turn-files on Message Edit", async () => {
    const manager = SessionManager.create(projectDir, sessionsDir);
    attachMessageIdentityGate(manager);
    const { driven, entry } = registerSession("s-compact-edit", manager);

    // Turn 1: creates first.ts
    await runTurn(entry, driven, "run-1", "turn 1", async (emit, sm) => {
      emit({ type: "agent_start" });
      const u1 = { role: "user" as const, content: "turn 1", timestamp: 1000, messageId: "u-1" };
      sm.appendMessage(u1 as never);
      emit({ type: "message_end", message: u1 });
      writeFileSync(join(projectDir, "first.ts"), "export const one = 1;\n");
      const a1 = {
        role: "assistant" as const,
        content: [{ type: "text", text: "Wrote first.ts" }],
        timestamp: 1001,
        messageId: "a-1",
      };
      emit({ type: "message_start", message: a1 });
      sm.appendMessage(a1 as never);
      emit({ type: "message_end", message: a1 });
      emit({ type: "agent_end", willRetry: false, messages: [u1, a1] });
    });

    // Turn 2: creates second.ts
    await runTurn(entry, driven, "run-2", "turn 2", async (emit, sm) => {
      emit({ type: "agent_start" });
      const u2 = { role: "user" as const, content: "turn 2", timestamp: 2000, messageId: "u-2" };
      sm.appendMessage(u2 as never);
      emit({ type: "message_end", message: u2 });
      writeFileSync(join(projectDir, "second.ts"), "export const two = 2;\n");
      const a2 = {
        role: "assistant" as const,
        content: [{ type: "text", text: "Wrote second.ts" }],
        timestamp: 2001,
        messageId: "a-2",
      };
      emit({ type: "message_start", message: a2 });
      sm.appendMessage(a2 as never);
      emit({ type: "message_end", message: a2 });
      emit({ type: "agent_end", willRetry: false, messages: [u2, a2] });
    });

    // Compaction summarizes Turn 1 while keeping Turn 2's user message onward.
    const u2Target = findUserEntryById(manager as never, "u-2");
    expect(u2Target).toBeDefined();
    manager.appendCompaction("Compacted turn 1", u2Target!.entryId, 1200);

    // Both Turn 1 (pre-compaction) and Turn 2 turn-files survive compaction!
    const compactedSnapshot = await queries.getSessionSnapshot("s-compact-edit");
    expect(compactedSnapshot.turnFiles).toEqual({
      "a-1": [{ path: "first.ts", status: "untracked" }],
      "a-2": [{ path: "second.ts", status: "untracked" }],
    });

    // Message Edit rewinds to just before u-2, abandoning Turn 2 and its compaction/turn-files.
    expect(u2Target!.parentId).not.toBeNull();
    manager.branch(u2Target!.parentId!);

    // Turn 2b on the new branch creates replacement.ts.
    await runTurn(entry, driven, "run-2b", "turn 2 edited", async (emit, sm) => {
      emit({ type: "agent_start" });
      const u2b = { role: "user" as const, content: "turn 2 edited", timestamp: 3000, messageId: "u-2b" };
      sm.appendMessage(u2b as never);
      emit({ type: "message_end", message: u2b });
      writeFileSync(join(projectDir, "replacement.ts"), "export const twoB = 2;\n");
      const a2b = {
        role: "assistant" as const,
        content: [{ type: "text", text: "Wrote replacement.ts" }],
        timestamp: 3001,
        messageId: "a-2b",
      };
      emit({ type: "message_start", message: a2b });
      sm.appendMessage(a2b as never);
      emit({ type: "message_end", message: a2b });
      emit({ type: "agent_end", willRetry: false, messages: [u2b, a2b] });
    });

    // Active branch keeps Turn 1 and Turn 2b, and abandoned a-2 turn-files are gone.
    const editedSnapshot = await queries.getSessionSnapshot("s-compact-edit");
    expect(editedSnapshot.turnFiles).toEqual({
      "a-1": [{ path: "first.ts", status: "untracked" }],
      "a-2b": [{ path: "replacement.ts", status: "untracked" }],
    });
    expect(editedSnapshot.turnFiles?.["a-2"]).toBeUndefined();

    // Disk reload agrees identically with the in-memory snapshot.
    const reopened = openSessionManager(manager.getSessionFile()!, sessionsDir);
    const reloaded = projectBranchTranscript({
      messages: [],
      sessionManager: reopened as never,
    });
    expect(reloaded.turnFiles).toEqual(editedSnapshot.turnFiles);
  });

  it("does not close the Turn prematurely on Pi 1.10 overflow-compaction retry (agent_end willRetry:false -> compaction -> agent.continue)", async () => {
    const manager = SessionManager.inMemory(projectDir);
    attachMessageIdentityGate(manager);
    const { driven, entry, eventLog } = registerSession("s-overflow-retry", manager);

    const outcome = await runTurn(
      entry,
      driven,
      "run-overflow",
      "big task",
      async (emit, sm) => {
        // Attempt 1: hits context overflow. Pi 1.10 emits agent_end with willRetry: false
        // before _handlePostAgentRun() runs _checkCompaction() and calls agent.continue().
        emit({ type: "agent_start" });
        const u1 = { role: "user" as const, content: "big task", timestamp: 1000, messageId: "u-ovf" };
        const u1EntryId = sm.appendMessage(u1 as never);
        emit({ type: "message_end", message: u1 });

        const overflowErr = {
          role: "assistant" as const,
          content: [],
          stopReason: "error",
          errorMessage: "prompt is too long: 210000 tokens > 200000 maximum",
          timestamp: 1001,
          messageId: "a-ovf-err",
        };
        emit({ type: "message_start", message: overflowErr });
        sm.appendMessage(overflowErr as never);
        emit({ type: "message_end", message: overflowErr });
        emit({ type: "agent_end", willRetry: false, messages: [u1, overflowErr] });

        // _handlePostAgentRun() runs overflow compaction and retries via agent.continue().
        emit({ type: "compaction_start", reason: "overflow" });
        sm.appendCompaction("Overflow compaction summary", u1EntryId, 210000);
        emit({ type: "compaction_end", reason: "overflow", willRetry: true, aborted: false });

        // Attempt 2 (agent.continue()): succeeds and modifies recovered.ts.
        emit({ type: "agent_start" });
        writeFileSync(join(projectDir, "recovered.ts"), "export const ok = true;\n");
        const recovered = {
          role: "assistant" as const,
          content: [{ type: "text", text: "Recovered after compaction." }],
          timestamp: 1002,
          messageId: "a-ovf-ok",
        };
        emit({ type: "message_start", message: recovered });
        emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "Recovered after compaction." },
        });
        sm.appendMessage(recovered as never);
        emit({ type: "message_end", message: recovered });
        emit({ type: "agent_end", willRetry: false, messages: [u1, recovered] });
      },
    );

    expect(outcome).toEqual({ status: "complete" });
    const events: AguiEvent[] = eventLog.readAfter(0).map((l) => l.event);

    // Exactly one RUN_STARTED (no duplicate on agent.continue()) and one terminal (RUN_FINISHED).
    expect(events.filter((e) => e.type === EventType.RUN_STARTED)).toHaveLength(1);
    const terminals = events.filter(
      (e) => e.type === EventType.RUN_FINISHED || e.type === EventType.RUN_ERROR,
    );
    expect(terminals).toHaveLength(1);
    expect(terminals[0]!.type).toBe(EventType.RUN_FINISHED);

    // FILES_CHANGED_EVENT emitted once, anchored to the recovered assistant message.
    const filesEvents = events.filter(isFilesChangedCustom);
    expect(filesEvents).toHaveLength(1);
    expect(filesEvents[0]!.value).toEqual({
      runId: "run-overflow",
      assistantMessageId: "a-ovf-ok",
      files: [{ path: "recovered.ts", status: "untracked" }],
    });

    // Persisted custom("turn_files") lands after compaction and is present in snapshot.
    const snapshot = await queries.getSessionSnapshot("s-overflow-retry");
    expect(snapshot.turnFiles).toEqual({
      "a-ovf-ok": [{ path: "recovered.ts", status: "untracked" }],
    });
    const branchIds = manager
      .getBranch()
      .filter((e) => e.type === "message")
      .map((e) => readPersistedMessageId(e));
    expect(branchIds).toContain("a-ovf-ok");
  });
});
