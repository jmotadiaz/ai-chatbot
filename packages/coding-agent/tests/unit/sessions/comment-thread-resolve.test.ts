import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Cold session loads only need the real SessionManager on disk; the heavy
    // Pi service/runtime assembly is not the subject of these tests.
    createAgentSessionRuntime: async (
      _factory: unknown,
      options: { sessionManager: unknown },
    ) => ({
      session: {
        sessionManager: options.sessionManager,
        messages: [],
        isStreaming: false,
        getSteeringMessages: () => [],
        getFollowUpMessages: () => [],
        dispose: () => {},
      },
    }),
  };
});

import { SessionEventLog } from "../../../src/agui/event-log";
import { startHttpTransport } from "../../../src/transports/http";
import {
  WorkerClient,
  WorkerRpcError,
  workerErrorDetails,
} from "../../../src/client/worker-client";
import {
  createSessionManager,
  openSessionManager,
} from "../../../src/session/message-identity";
import { resolveSessionDir } from "../../../src/session/session-file-lookup";
import { COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE } from "../../../src/session/comment-threads";
import {
  COMMENT_THREAD_RESOLVED_CUSTOM_TYPE,
  type BranchEntryLike,
} from "../../../src/agui/branch-transcript-projector";
import { RpcErrorCode, type CommentAnchor } from "../../../src/protocol";
import { createCodingAgentWorkspace } from "../../../src/workspace/create-coding-agent-workspace";
import { createTestWorkerContext, type TestWorkerContext } from "../../helpers/test-context";

function fileAnchor(): CommentAnchor {
  return {
    kind: "file",
    path: "src/a.ts",
    startLine: 1,
    endLine: 1,
    excerpt: "const a = 1;",
  };
}

function seedBranch(sessionId: string, threadIds: string[]): BranchEntryLike[] {
  return threadIds.map((threadId, index) => ({
    type: "message",
    id: `${sessionId}-entry-${index}`,
    parentId: index === 0 ? null : `${sessionId}-entry-${index - 1}`,
    message: {
      role: "user",
      content: `review ${index}`,
      messageId: `${sessionId}-u-${index}`,
      commentInputs: [
        {
          threadId,
          messageId: `${sessionId}-m-${index}`,
          anchor: fileAnchor(),
          text: "why?",
          timestamp: 1000 + index,
        },
      ],
    },
  }));
}

describe("setCommentThreadResolved in the Coding Agent Worker", () => {
  let ctx: TestWorkerContext;
  let workspace: ReturnType<typeof createCodingAgentWorkspace>;
  let server: ReturnType<typeof startHttpTransport>;
  let baseUrl: string;
  let client: WorkerClient;

  beforeAll(async () => {
    ctx = createTestWorkerContext();
    mkdirSync(path.join(ctx.projectsRoot, "demo"), { recursive: true });

    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const { port } = reservation.address() as AddressInfo;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    baseUrl = `http://127.0.0.1:${port}`;

    workspace = createCodingAgentWorkspace(ctx.workerConfig);
    server = startHttpTransport({ port, host: "127.0.0.1", workspace });
    await new Promise<void>((resolve) => server.once("listening", resolve));
    client = new WorkerClient(baseUrl);
  });

  afterAll(() => {
    server?.close();
    ctx?.cleanup();
  });

  beforeEach(() => {
    workspace.getSessionRegistry().clear();
  });

  function createOnDiskSession(sessionId: string, threadId: string) {
    const sessionDir = resolveSessionDir(ctx.sessionsDir, ctx.agentDir);
    const manager = createSessionManager(ctx.sessionsDir, sessionDir, {
      id: sessionId,
    });
    const anchor = fileAnchor();
    manager.appendMessage({
      role: "user",
      content: "review",
      timestamp: 1000,
      messageId: `${sessionId}-u1`,
      commentInputs: [
        {
          threadId,
          messageId: `${sessionId}-m1`,
          anchor,
          text: "why?",
          timestamp: 1000,
        },
      ],
    } as never);
    const sessionFile = manager.getSessionFile();
    expect(sessionFile).toBeTruthy();
    return { sessionFile: sessionFile!, anchor };
  }

  function seedInMemorySession(
    sessionId: string,
    options: {
      running?: boolean;
      activeRun?: boolean;
      threadIds?: string[];
    } = {},
  ) {
    const branch = seedBranch(sessionId, options.threadIds ?? ["t_known"]);
    const appendCustomEntry = vi.fn((customType: string, data: unknown) => {
      branch.push({
        type: "custom",
        id: `${sessionId}-custom-${branch.length}`,
        parentId: branch[branch.length - 1]?.id ?? null,
        customType,
        data,
      });
    });
    const entry: Record<string, unknown> = {
      sessionId,
      project: "demo",
      runtime: {
        session: {
          messages: [],
          isStreaming: options.running ?? false,
          sessionManager: {
            getBranch: () => branch,
            appendCustomEntry,
          },
        },
      } as never,
      eventLog: new SessionEventLog(),
    };
    if (options.activeRun) {
      entry.activeRun = {
        runId: "run-busy",
        startSeq: 0,
        unsubscribe: () => {},
        sawTerminal: false,
      };
    }
    workspace.getSessionRegistry().set(sessionId, entry as never);
    return { branch, appendCustomEntry };
  }

  it("loads a cold session from disk and persists resolved true/false across reloads", async () => {
    const { sessionFile } = createOnDiskSession("resolve-cold", "t_cold");
    expect(workspace.getSessionRegistry().has("resolve-cold")).toBe(false);

    const resolved = await client.setCommentThreadResolved({
      sessionId: "resolve-cold",
      project: "demo",
      threadId: "t_cold",
      resolved: true,
    });
    expect(resolved).toEqual({ threadId: "t_cold", resolved: true });
    expect(workspace.getSessionRegistry().has("resolve-cold")).toBe(true);

    let snapshot = await client.getSessionSnapshot({ sessionId: "resolve-cold" });
    expect(snapshot.commentThreads?.[0]?.resolved).toBe(true);

    // Drop the in-memory runtime and re-read the persisted custom entry from disk.
    workspace.getSessionRegistry().clear();
    snapshot = await client.getSessionSnapshot({
      sessionId: "resolve-cold",
      project: "demo",
    });
    expect(snapshot.commentThreads).toHaveLength(1);
    expect(snapshot.commentThreads![0]).toMatchObject({
      id: "t_cold",
      resolved: true,
    });
    expect(snapshot.commentThreads![0]!.messages).toHaveLength(1);

    workspace.getSessionRegistry().clear();
    const reopened = await client.setCommentThreadResolved({
      sessionId: "resolve-cold",
      project: "demo",
      threadId: "t_cold",
      resolved: false,
    });
    expect(reopened).toEqual({ threadId: "t_cold", resolved: false });

    workspace.getSessionRegistry().clear();
    snapshot = await client.getSessionSnapshot({
      sessionId: "resolve-cold",
      project: "demo",
    });
    expect(snapshot.commentThreads?.[0]?.resolved).toBe(false);

    const reloaded = openSessionManager(sessionFile, ctx.sessionsDir);
    const resolutions = reloaded
      .getBranch()
      .filter(
        (entry) =>
          entry.type === "custom" &&
          entry.customType === COMMENT_THREAD_RESOLVED_CUSTOM_TYPE,
      )
      .map((entry) => (entry as { data?: unknown }).data);
    expect(resolutions).toEqual([
      { threadId: "t_cold", resolved: true },
      { threadId: "t_cold", resolved: false },
    ]);
  });

  it("rejects with 404 when the session or the thread does not exist", async () => {
    const missingSession = await client
      .setCommentThreadResolved({
        sessionId: "does-not-exist",
        project: "demo",
        threadId: "t1",
        resolved: true,
      })
      .then(
        () => {
          throw new Error("expected rejection");
        },
        (err: unknown) => err,
      );
    expect(missingSession).toBeInstanceOf(WorkerRpcError);
    expect(workerErrorDetails(missingSession).code).toBe(
      RpcErrorCode.SESSION_NOT_FOUND,
    );

    seedInMemorySession("resolve-missing-thread", { threadIds: ["t_known"] });
    const missingThread = await client
      .setCommentThreadResolved({
        sessionId: "resolve-missing-thread",
        threadId: "t_unknown",
        resolved: true,
      })
      .then(
        () => {
          throw new Error("expected rejection");
        },
        (err: unknown) => err,
      );
    expect(missingThread).toBeInstanceOf(WorkerRpcError);
    const details = workerErrorDetails(missingThread);
    expect(details.code).toBe(RpcErrorCode.SESSION_NOT_FOUND);
    expect(details.message).toContain("t_unknown");
  });

  it("rejects with 409 while a Turn is streaming or activeRun is set, without writing to the branch", async () => {
    for (const mode of ["streaming", "activeRun"] as const) {
      const sessionId = `resolve-busy-${mode}`;
      const { branch, appendCustomEntry } = seedInMemorySession(sessionId, {
        running: mode === "streaming",
        activeRun: mode === "activeRun",
        threadIds: ["t_busy"],
      });
      const branchLength = branch.length;

      const error = await client
        .setCommentThreadResolved({
          sessionId,
          threadId: "t_busy",
          resolved: true,
        })
        .then(
          () => {
            throw new Error("expected rejection");
          },
          (err: unknown) => err,
        );

      expect(error).toBeInstanceOf(WorkerRpcError);
      expect(workerErrorDetails(error)).toEqual({
        code: RpcErrorCode.QUEUE_CONFLICT,
        message: COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE,
      });
      expect(appendCustomEntry).not.toHaveBeenCalled();
      expect(branch).toHaveLength(branchLength);
    }
  });

  it("reopens a resolved thread when a later user reply commentInputs lands on it in the branch", async () => {
    const { sessionFile, anchor } = createOnDiskSession(
      "resolve-reopen",
      "t_reopen",
    );
    await client.setCommentThreadResolved({
      sessionId: "resolve-reopen",
      project: "demo",
      threadId: "t_reopen",
      resolved: true,
    });
    workspace.getSessionRegistry().clear();

    // Simulate the next Turn's persisted user message replying to the thread.
    const writer = openSessionManager(sessionFile, ctx.sessionsDir);
    writer.appendMessage({
      role: "user",
      content: "follow-up",
      timestamp: 2000,
      messageId: "reply-u2",
      commentInputs: [
        {
          threadId: "t_reopen",
          messageId: "reply-m2",
          anchor,
          text: "still open",
          timestamp: 2000,
        },
      ],
    } as never);

    const snapshot = await client.getSessionSnapshot({
      sessionId: "resolve-reopen",
      project: "demo",
    });
    const thread = snapshot.commentThreads?.find(
      (candidate) => candidate.id === "t_reopen",
    );
    expect(thread?.resolved).toBe(false);
    expect(thread?.messages.map((message) => message.text)).toEqual([
      "why?",
      "still open",
    ]);
    expect(thread?.messages.map((message) => message.userMessageId)).toEqual([
      "resolve-reopen-u1",
      "reply-u2",
    ]);
  });

  it("rejects malformed params with 400 before touching the session", async () => {
    seedInMemorySession("resolve-invalid", { threadIds: ["t_known"] });
    const res = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "setCommentThreadResolved",
        params: {
          sessionId: "resolve-invalid",
          threadId: "t_known",
          resolved: "yes",
        },
        id: 1,
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      id: 1,
      error: { code: RpcErrorCode.INVALID_PARAMS },
    });
  });
});
