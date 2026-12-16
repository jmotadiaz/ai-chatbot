import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  type Model,
} from "@earendil-works/pi-coding-agent";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionEventLog } from "../../../src/agui/event-log";
import { AguiEventType as EventType } from "../../../src/agui/agui-event";
import { SessionRegistry } from "../../../src/session/session-registry";
import { findUserEntryById } from "../../../src/agui/branch-transcript-projector";
import { TurnRunner } from "../../../src/session/turn-runner";
import type { SessionEntry } from "../../../src/session/session-entry";

type Message = {
  role: string;
  content: unknown;
  timestamp: number;
  messageId?: string;
  clientMessageId?: string;
};

const assistantMessage = (timestamp: number): Message => ({
  role: "assistant",
  content: [{ type: "text", text: `answer ${timestamp}` }],
  timestamp,
});

/**
 * A Pi session shaped like a real one: user/assistant pairs appended to a
 * real in-memory `SessionManager`, with `navigateTree` implemented with the
 * SDK's own semantics for a user-message target (leaf moves to its parent and
 * the visible message list is rebuilt from the tree).
 */
function createBranchableSession() {
  const manager = SessionManager.inMemory("/tmp/message-edit-project");
  const visibleMessages = () => manager.buildSessionContext().messages as unknown as Message[];

  const listeners = new Set<(event: unknown) => void>();

  const session: any = {
    sessionManager: manager,
    agent: { state: { messages: visibleMessages() } },
    isStreaming: false,
    thinkingLevel: "off",
    model: { provider: "model-gateway", id: "test-model" },
    getAvailableThinkingLevels: () => ["off", "high"],
    setThinkingLevel: vi.fn(),
    setModel: vi.fn(),
    subscribe: vi.fn((listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    prompt: vi.fn(() => {
      // One `agent_start` is enough for the translator to emit RUN_STARTED,
      // right after which the collector appends the run's MESSAGES_SNAPSHOT.
      for (const listener of listeners) listener({ type: "agent_start" });
      return Promise.resolve();
    }),
    resourceLoader: {
      getSkills: () => ({ skills: [] }),
      getExtensions: () => ({ extensions: [] }),
      getAppendSystemPrompt: () => [],
    },
    systemPrompt: "",
    navigateTree: vi.fn(async (targetId: string) => {
      const target = manager.getEntry(targetId);
      if (!target) throw new Error(`Entry ${targetId} not found`);
      if (target.parentId === null) manager.resetLeaf();
      else manager.branch(target.parentId);
      session.agent.state.messages = visibleMessages();
      return { cancelled: false };
    }),
  };
  Object.defineProperty(session, "messages", { get: visibleMessages });

  /** Append a user/assistant pair; returns the user message's persisted id. */
  const appendTurn = (timestamp: number, text: string, messageId?: string) => {
    const user: Message = { role: "user", content: text, timestamp };
    if (messageId) user.messageId = messageId;
    const userEntryId = manager.appendMessage(user as never);
    manager.appendMessage(assistantMessage(timestamp + 1) as never);
    return messageId ?? userEntryId;
  };

  return { manager, session, appendTurn };
}
describe("findUserEntryById", () => {
  it("resolves persisted messageId, falls back to clientMessageId, and then Pi entry.id", () => {
    const manager = SessionManager.inMemory("/tmp/message-edit-project");
    const first = manager.appendMessage({
      role: "user",
      content: "persisted pk",
      timestamp: 1000,
      messageId: "pk-user-1",
      clientMessageId: "legacy-ignored",
    } as never);
    const second = manager.appendMessage({
      role: "user",
      content: "historical client id",
      timestamp: 1000,
      clientMessageId: "client-legacy-2",
    } as never);
    const third = manager.appendMessage({
      role: "user",
      content: "oldest entry without ids",
      timestamp: 1000,
    } as never);
    const answered = manager.appendMessage({
      ...assistantMessage(2000),
      messageId: "pk-assistant-1",
    } as never);

    expect(findUserEntryById(manager, "pk-user-1")?.entryId).toBe(first);
    expect(findUserEntryById(manager, "legacy-ignored")).toBeUndefined();
    expect(findUserEntryById(manager, "client-legacy-2")?.entryId).toBe(second);
    expect(findUserEntryById(manager, third)?.entryId).toBe(third);
    // Timestamp-derived ids are never accepted.
    expect(findUserEntryById(manager, "u-1000")).toBeUndefined();
    // Assistant messages are not Message Edit targets.
    expect(findUserEntryById(manager, "pk-assistant-1")).toBeUndefined();
    expect(findUserEntryById(manager, answered)).toBeUndefined();
  });
});

describe("Message Edit (rewind before prompting)", () => {
  let registry: SessionRegistry;
  let runner: TurnRunner;
  let projectsRoot: string;

  beforeEach(() => {
    projectsRoot = mkdtempSync(join(tmpdir(), "message-edit-"));
    registry = new SessionRegistry(undefined, { projectsRoot });
    runner = new TurnRunner(registry);
  });

  afterEach(() => {
    rmSync(projectsRoot, { recursive: true, force: true });
  });

  function seed(sessionId: string, mock: ReturnType<typeof createBranchableSession>): SessionEntry {
    const entry: SessionEntry = {
      sessionId,
      project: "p",
      runtime: { session: mock.session } as never,
      eventLog: new SessionEventLog(),
    };
    registry.set(sessionId, entry);
    return entry;
  }

  it("rewinds to just before the edited message and ships the shortened snapshot", async () => {
    const mock = createBranchableSession();
    mock.appendTurn(1000, "first question", "client-1");
    const edited = mock.appendTurn(2000, "second question", "client-2");
    const entry = seed("s1", mock);

    const stream = await runner.sendPrompt("s1", "edited question", [{ id: "u1", role: "user", content: "edited question" }], "r1", {
      branchFromMessageId: edited,
    });

    expect(mock.session.navigateTree).toHaveBeenCalledTimes(1);
    const [targetId] = mock.session.navigateTree.mock.calls[0]!;
    expect(mock.manager.getEntry(targetId as string)?.type).toBe("message");
    // Visible history is now only the first question and its answer.
    expect(mock.session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);

    const snapshot = entry
      .eventLog!.readAfter(0)
      .map((logged) => logged.event)
      .find((event) => event.type === EventType.MESSAGES_SNAPSHOT) as
      | { messages: Array<{ role: string }> }
      | undefined;
    expect(snapshot?.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);

    await stream.cancel();
  });

  it("parks the resume cursor at the tail so a reconnect never replays the abandoned branch", async () => {
    const mock = createBranchableSession();
    const first = mock.appendTurn(1000, "first question", "client-1");
    mock.appendTurn(2000, "second question", "client-2");
    const entry = seed("s2", mock);
    entry.eventLog!.append({ type: EventType.RUN_STARTED, threadId: "s2", runId: "old-run", timestamp: 1 } as never);

    const stream = await runner.sendPrompt("s2", "edited", undefined, "r2", { branchFromMessageId: first });

    expect(entry.snapshotCursorSeq).toBe(1);
    await stream.cancel();
  });

  it("refuses a message that is not in the active session history", async () => {
    const mock = createBranchableSession();
    mock.appendTurn(1000, "first question", "client-1");
    seed("s3", mock);

    const rejected = runner.sendPrompt("s3", "edited", undefined, "r3", {
      branchFromMessageId: "nope",
    });
    await expect(rejected).rejects.toThrow("Message not found in the active session history");
    // Typed pre-stream failure: the RPC border answers a 404 (ADR 0016).
    await expect(rejected).rejects.toMatchObject({ name: "SessionNotFoundError", code: 404 });
    expect(mock.session.navigateTree).not.toHaveBeenCalled();
    expect(mock.session.prompt).not.toHaveBeenCalled();
  });

  it("refuses to rewind into an abandoned branch", async () => {
    const mock = createBranchableSession();
    const abandoned = mock.appendTurn(1000, "abandoned question", "client-1");
    // A previous rewind already took the first turn off the active path:
    // reset the leaf to the root and start a second branch.
    mock.manager.resetLeaf();
    mock.appendTurn(2000, "surviving question", "client-2");
    seed("s4", mock);

    const rejected = runner.sendPrompt("s4", "edited", undefined, "r4", {
      branchFromMessageId: abandoned,
    });
    await expect(rejected).rejects.toThrow("Message not found in the active session history");
    await expect(rejected).rejects.toMatchObject({ code: 404 });
  });

  it("refuses to rewind while the agent is running", async () => {
    const mock = createBranchableSession();
    const first = mock.appendTurn(1000, "first question", "client-1");
    mock.session.isStreaming = true;
    seed("s5", mock);

    const rejected = runner.sendPrompt("s5", "edited", undefined, "r5", {
      branchFromMessageId: first,
    });
    await expect(rejected).rejects.toThrow("Cannot edit a message while the agent is running");
    // A turn-state conflict, not a server fault: the RPC answers a 409.
    await expect(rejected).rejects.toMatchObject({ name: "ConflictError", code: 409 });
    expect(mock.session.navigateTree).not.toHaveBeenCalled();
  });

  it("delegates to navigateTree when the edited message is already the leaf", async () => {
    const mock = createBranchableSession();
    mock.appendTurn(1000, "first question", "client-1");
    const answerId = mock.manager.getLeafId();
    const failing: Message = { role: "user", content: "boom", timestamp: 3000, clientMessageId: "client-3" };
    const leafEntryId = mock.manager.appendMessage(failing as never);
    seed("s6", mock);

    const stream = await runner.sendPrompt("s6", "edited boom", undefined, "r6", {
      branchFromMessageId: "client-3",
    });

    // Pi 1.10.0 navigateTree moves a leaf user message to its parent directly.
    expect(mock.session.navigateTree).toHaveBeenCalledTimes(1);
    expect(mock.session.navigateTree).toHaveBeenCalledWith(leafEntryId, { summarize: false });
    expect(mock.session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(mock.manager.getLeafId()).toBe(answerId);

    await stream.cancel();
  });
});

describe("Pi 1.10.0 real AgentSession navigateTree at leaf", () => {
  const dummyModel: Model<any> = {
    id: "test-model",
    name: "Test Model",
    provider: "model-gateway",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:4000/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };

  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "pi-navigate-tree-leaf-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function createRealSession(manager: SessionManager) {
    const resourceLoader = new DefaultResourceLoader({
      cwd: tempDir,
      agentDir: tempDir,
      noSkills: true,
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd: tempDir,
      agentDir: tempDir,
      resourceLoader,
      sessionManager: manager,
      model: dummyModel,
      noTools: "all",
    });
    await session.bindExtensions({ mode: "rpc" });
    return session;
  }

  it("rewinds a leaf user message with a parent (parentId !== null) via real navigateTree", async () => {
    const manager = SessionManager.inMemory(tempDir);
    manager.appendMessage({
      role: "user",
      content: "first question",
      timestamp: 1000,
      clientMessageId: "client-1",
    } as never);
    const answerId = manager.appendMessage(assistantMessage(1001) as never);
    const leafUserId = manager.appendMessage({
      role: "user",
      content: "failed turn question",
      timestamp: 2000,
      clientMessageId: "client-2",
    } as never);

    expect(manager.getLeafId()).toBe(leafUserId);
    expect(manager.getEntry(leafUserId)?.parentId).toBe(answerId);

    const session = await createRealSession(manager);
    const registry = new SessionRegistry(undefined, { projectsRoot: tempDir });
    const runner = new TurnRunner(registry);
    // Stub prompt on the real AgentSession so TurnRunner runs real rewindForMessageEdit -> real navigateTree
    // without attempting a network LLM request.
    vi.spyOn(session, "prompt").mockResolvedValue(undefined);
    registry.set("real-leaf-parent", {
      sessionId: "real-leaf-parent",
      project: "p",
      runtime: { session } as never,
      eventLog: new SessionEventLog(),
    });

    const stream = await runner.sendPrompt("real-leaf-parent", "edited question", undefined, "r-leaf-1", {
      branchFromMessageId: "client-2",
    });

    expect(manager.getLeafId()).toBe(answerId);
    expect(session.messages.map((m) => m.role)).toEqual(["user", "assistant"]);

    await stream.cancel();
    session.dispose();
  });

  it("resets leaf to null when the first user message in the session is at the leaf (parentId === null)", async () => {
    const manager = SessionManager.inMemory(tempDir);
    const firstUserId = manager.appendMessage({
      role: "user",
      content: "only question",
      timestamp: 1000,
      clientMessageId: "client-first",
    } as never);

    expect(manager.getLeafId()).toBe(firstUserId);
    expect(manager.getEntry(firstUserId)?.parentId).toBeNull();

    const session = await createRealSession(manager);
    const registry = new SessionRegistry(undefined, { projectsRoot: tempDir });
    const runner = new TurnRunner(registry);
    vi.spyOn(session, "prompt").mockResolvedValue(undefined);
    registry.set("real-leaf-root", {
      sessionId: "real-leaf-root",
      project: "p",
      runtime: { session } as never,
      eventLog: new SessionEventLog(),
    });

    const stream = await runner.sendPrompt("real-leaf-root", "edited first question", undefined, "r-leaf-root", {
      branchFromMessageId: "client-first",
    });

    expect(manager.getLeafId()).toBeNull();
    expect(session.messages).toEqual([]);

    await stream.cancel();
    session.dispose();
  });
});
