import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  AguiEventType as EventType,
  isFilesChangedCustom,
  isTerminal,
  type AguiEvent,
} from "../../../src/agui/agui-event";
import { SessionEventLog } from "../../../src/agui/event-log";
import { TURN_FILES_CUSTOM_TYPE } from "../../../src/agui/branch-transcript-projector";
import { attachMessageIdentityGate } from "../../../src/session/message-identity";
import { captureGitFileState, type GitFileState } from "../../../src/session/turn-git-state";
import type { SessionEntry } from "../../../src/session/session-entry";
import { clearInheritedGitRepositoryEnv } from "../../helpers/git-env";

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

const { createTurnFinalizer, startTurnCollector } = await import(
  "../../../src/session/turn-collector"
);

function makeEntry(sessionId = "s-latch"): {
  entry: SessionEntry;
  eventLog: SessionEventLog;
} {
  const eventLog = new SessionEventLog();
  const entry = {
    sessionId,
    project: "demo",
    runtime: { session: {} } as never,
    eventLog,
    activeRun: {
      runId: "run-1",
      startSeq: 1,
      unsubscribe: () => {},
      sawTerminal: false,
    },
  } as SessionEntry;
  return { entry, eventLog };
}

function terminalEventsIn(eventLog: SessionEventLog): AguiEvent[] {
  return eventLog
    .readAfter(0)
    .map((logged) => logged.event)
    .filter(isTerminal);
}

describe("finalizeTurn real latch (regression)", () => {
  beforeEach(() => {
    trace.events.length = 0;
  });

  it("emits exactly one terminal event when captureGitFileState rejects alongside concurrent and subsequent fallback calls", async () => {
    const { entry, eventLog } = makeEntry("s-git-fail");
    let rejectCapture!: (err: unknown) => void;
    const captureGitState = vi.fn(
      () =>
        new Promise<GitFileState | null>((_resolve, reject) => {
          rejectCapture = reject;
        }),
    );
    const verifyPostcondition = vi.fn();

    const finalizer = createTurnFinalizer({
      entry,
      runId: "run-git-fail",
      turnBaseline: new Map(),
      projectsRoot: "/virtual/projects",
      getLastRenderableAssistantId: () => "a-1",
      aguiEventCounts: {},
      verifyPostcondition,
      captureGitState,
    });

    const runFinished: AguiEvent = {
      type: EventType.RUN_FINISHED,
      threadId: "s-git-fail",
      runId: "run-git-fail",
      timestamp: 1000,
    };
    const fallbackError: AguiEvent = {
      type: EventType.RUN_ERROR,
      threadId: "s-git-fail",
      runId: "run-git-fail",
      message: "fallback error",
      timestamp: 1001,
    };

    const first = finalizer.finalizeTurn(runFinished);
    // Concurrent caller while captureGitState is still in-flight receives the same flush.
    const concurrent = finalizer.finalizeTurn(fallbackError);
    expect(concurrent).toBe(first);

    rejectCapture(new Error("git status failed"));
    await Promise.all([first, concurrent]);

    // Subsequent fallback call AFTER the catch block settled MUST NOT append a second terminal.
    const subsequent = finalizer.finalizeTurn(fallbackError);
    expect(subsequent).toBe(first);
    await subsequent;

    const terminals = terminalEventsIn(eventLog);
    expect(terminals).toHaveLength(1);
    expect(terminals[0]).toEqual(runFinished);

    expect(
      eventLog
        .readAfter(0)
        .map((l) => l.event)
        .filter(isFilesChangedCustom),
    ).toHaveLength(0);
    expect(verifyPostcondition).toHaveBeenCalledTimes(1);
    expect(captureGitState).toHaveBeenCalledTimes(1);

    const warnings = trace.events.filter(
      (e) => e.level === "warn" && e.eventName === "session.turn_files_failed",
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.payload).toMatchObject({
      sessionId: "s-git-fail",
      runId: "run-git-fail",
    });
    expect(String((warnings[0]!.payload as { error: string }).error)).toContain(
      "git status failed",
    );
  });

  it("emits exactly one terminal event when diffTurnFiles throws and a fallback invocation follows", async () => {
    const { entry, eventLog } = makeEntry("s-diff-fail");
    const diffFiles = vi.fn(() => {
      throw new Error("corrupt git fingerprint");
    });

    const finalizer = createTurnFinalizer({
      entry,
      runId: "run-diff-fail",
      turnBaseline: new Map(),
      projectsRoot: "/virtual/projects",
      getLastRenderableAssistantId: () => "a-diff",
      aguiEventCounts: {},
      captureGitState: async () => new Map(),
      diffFiles,
    });

    const runFinished: AguiEvent = {
      type: EventType.RUN_FINISHED,
      threadId: "s-diff-fail",
      runId: "run-diff-fail",
      timestamp: 2000,
    };
    const fallbackError: AguiEvent = {
      type: EventType.RUN_ERROR,
      threadId: "s-diff-fail",
      runId: "run-diff-fail",
      message: "second terminal attempt",
      timestamp: 2001,
    };

    await finalizer.finalizeTurn(runFinished);
    await finalizer.finalizeTurn(fallbackError);

    const terminals = terminalEventsIn(eventLog);
    expect(terminals).toHaveLength(1);
    expect(terminals[0]).toEqual(runFinished);

    const warnings = trace.events.filter(
      (e) => e.level === "warn" && e.eventName === "session.turn_files_failed",
    );
    expect(warnings).toHaveLength(1);
    expect(String((warnings[0]!.payload as { error: string }).error)).toContain(
      "corrupt git fingerprint",
    );
  });

  it("logs session.turn_files_failed and keeps a single terminal when appendCustomEntry throws, even under re-entrant and subsequent calls", async () => {
    const { entry, eventLog } = makeEntry("s-append-fail");
    const appendCustomEntry = vi.fn(() => {
      throw new Error("ENOSPC: no space left on device");
    });

    const finalizer = createTurnFinalizer({
      entry,
      runId: "run-append-fail",
      turnBaseline: new Map(),
      projectsRoot: "/virtual/projects",
      getLastRenderableAssistantId: () => "a-disk",
      sessionManager: { appendCustomEntry },
      aguiEventCounts: {},
      captureGitState: async () => new Map(),
      diffFiles: () => [{ path: "src/app.ts", status: "modified" }],
    });

    const fallbackError: AguiEvent = {
      type: EventType.RUN_ERROR,
      threadId: "s-append-fail",
      runId: "run-append-fail",
      message: "re-entrant terminal",
      timestamp: 3001,
    };

    // Attempt a re-entrant call from an eventLog subscriber when the first terminal lands.
    const unsubscribe = eventLog.subscribe(() => {
      void finalizer.finalizeTurn(fallbackError);
    });

    const runFinished: AguiEvent = {
      type: EventType.RUN_FINISHED,
      threadId: "s-append-fail",
      runId: "run-append-fail",
      timestamp: 3000,
    };

    await finalizer.finalizeTurn(runFinished);
    await finalizer.finalizeTurn(fallbackError);
    unsubscribe();

    expect(appendCustomEntry).toHaveBeenCalledTimes(1);
    expect(appendCustomEntry).toHaveBeenCalledWith(TURN_FILES_CUSTOM_TYPE, {
      runId: "run-append-fail",
      assistantMessageId: "a-disk",
      files: [{ path: "src/app.ts", status: "modified" }],
    });

    // Failed persistence must NOT emit FILES_CHANGED_EVENT.
    expect(
      eventLog
        .readAfter(0)
        .map((l) => l.event)
        .filter(isFilesChangedCustom),
    ).toHaveLength(0);

    const terminals = terminalEventsIn(eventLog);
    expect(terminals).toHaveLength(1);
    expect(terminals[0]).toEqual(runFinished);

    const warnings = trace.events.filter(
      (e) => e.level === "warn" && e.eventName === "session.turn_files_failed",
    );
    expect(warnings).toHaveLength(1);
    expect(String((warnings[0]!.payload as { error: string }).error)).toContain("ENOSPC");
  });
});

describe("startTurnCollector turn_files failure resilience", () => {
  let rootDir: string;
  let projectDir: string;
  let restoreGitEnv: (() => void) | undefined;

  beforeEach(() => {
    trace.events.length = 0;
    restoreGitEnv = clearInheritedGitRepositoryEnv();
    rootDir = mkdtempSync(join(tmpdir(), "turn-latch-e2e-"));
    projectDir = join(rootDir, "demo");
    execFileSync("mkdir", ["-p", projectDir]);
    execFileSync("git", ["init", "-q"], { cwd: projectDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: projectDir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: projectDir });
    writeFileSync(join(projectDir, "README.md"), "initial\n");
    execFileSync("git", ["add", "README.md"], { cwd: projectDir });
    execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: projectDir });
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
    restoreGitEnv?.();
    restoreGitEnv = undefined;
  });

  it("finishes cleanly with a single terminal event when appendCustomEntry('turn_files', ...) throws", async () => {
    const manager = SessionManager.inMemory(projectDir);
    attachMessageIdentityGate(manager);

    const originalAppendCustom = manager.appendCustomEntry.bind(manager);
    vi.spyOn(manager, "appendCustomEntry").mockImplementation((customType, data) => {
      if (customType === TURN_FILES_CUSTOM_TYPE) {
        throw new Error("disk full on turn_files");
      }
      return originalAppendCustom(customType, data);
    });

    const listeners = new Set<(event: unknown) => void>();
    const emit = (event: unknown) => {
      for (const listener of [...listeners]) listener(event);
    };
    const session = {
      messages: [] as unknown[],
      isStreaming: false,
      sessionManager: manager,
      subscribe(listener: (event: unknown) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async prompt() {
        emit({ type: "agent_start" });
        const userMsg = {
          role: "user" as const,
          content: "edit file",
          timestamp: 1000,
          messageId: "u-disk-fail",
        };
        manager.appendMessage(userMsg as never);
        emit({ type: "message_end", message: userMsg });

        writeFileSync(join(projectDir, "README.md"), "modified\n");

        const assistantMsg = {
          role: "assistant" as const,
          content: [{ type: "text", text: "Updated README.md" }],
          timestamp: 1001,
          messageId: "a-disk-fail",
        };
        emit({ type: "message_start", message: assistantMsg });
        manager.appendMessage(assistantMsg as never);
        emit({ type: "message_end", message: assistantMsg });
        emit({ type: "agent_end", willRetry: false, messages: [userMsg, assistantMsg] });
      },
    };

    const eventLog = new SessionEventLog();
    const entry = {
      sessionId: "s-collector-disk-fail",
      project: "demo",
      runtime: { session } as never,
      eventLog,
    } as SessionEntry;

    const baseline = await captureGitFileState(projectDir);
    const collector = startTurnCollector({
      entry,
      runId: "run-collector-disk-fail",
      prompt: "edit file",
      messages: [{ id: "optimistic-1", role: "user", content: "edit file" }],
      emitMessagesSnapshot: true,
      expandPrompt: false,
      turnBaseline: baseline,
      projectsRoot: rootDir,
    });

    const outcome = await collector.finished;

    expect(outcome).toEqual({ status: "complete" });
    expect(entry.activeRun).toBeUndefined();

    const events = eventLog.readAfter(0).map((l) => l.event);
    expect(events.filter(isFilesChangedCustom)).toHaveLength(0);

    const terminals = events.filter(isTerminal);
    expect(terminals).toHaveLength(1);
    expect(terminals[0]!.type).toBe(EventType.RUN_FINISHED);

    const warnings = trace.events.filter(
      (e) => e.level === "warn" && e.eventName === "session.turn_files_failed",
    );
    expect(warnings).toHaveLength(1);
    expect(String((warnings[0]!.payload as { error: string }).error)).toContain(
      "disk full on turn_files",
    );
  });
});
