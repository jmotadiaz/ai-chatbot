import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { rpcErrorReply, rpcResult, rpcStream } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

const { USER_ID, OTHER_ID } = vi.hoisted(() => ({
  USER_ID: "00000000-0000-0000-0000-00000000c002",
  OTHER_ID: "00000000-0000-0000-0000-00000000c003",
}));

vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    (handler: unknown) =>
    async (req: Request, ctx?: { params: Promise<Record<string, string>> }) =>
      (
        handler as (
          user: { id: string },
          req: Request,
          ctx: { params: Promise<Record<string, string>> },
        ) => Promise<Response>
      )(
        { id: USER_ID },
        req,
        ctx ?? { params: Promise.resolve({}) },
      ),
}));

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
  FileTraceSink: class {
    async open() {}
    async close() {}
  },
  runWithTraceContext: <T>(_ctx: unknown, fn: () => Promise<T>) => fn(),
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import {
  codingAgentSessions,
  user as userTable,
} from "@/lib/infrastructure/db/schema";
import { POST } from "@/app/(chat)/api/agent/code/route";
import { POST as POST_RESOLVE } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/comment-threads/[threadId]/resolve/route";
import type { RequestMessage } from "@/lib/features/code/run-request-messages";

const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;
let db: Awaited<ReturnType<typeof setupTestDb>>;

async function sessionLabel(sessionId = "s"): Promise<string | null | undefined> {
  const [row] = await db
    .select()
    .from(codingAgentSessions)
    .where(eq(codingAgentSessions.sessionId, sessionId));
  return row?.label;
}

function sendPromptCalls() {
  return scenario.calls.filter((call) => call.method === "sendPrompt");
}

function resolveCalls() {
  return scenario.calls.filter(
    (call) => call.method === "setCommentThreadResolved",
  );
}

function makeRunRequest(options: {
  forwardedProps?: Record<string, unknown>;
  messages?: RequestMessage[];
}) {
  return new Request("http://test/api/agent/code", {
    method: "POST",
    body: JSON.stringify({
      threadId: "t1",
      runId: "run-comment",
      context: [
        { description: "project", value: "p" },
        { description: "sessionId", value: "s" },
        { description: "modelId", value: "Deepseek v4.1 Flash" },
      ],
      messages: options.messages ?? [
        { id: "u1", role: "user", content: "please review" },
      ],
      forwardedProps: options.forwardedProps ?? {},
    }),
  });
}

function makeResolveRequest(body: unknown) {
  return new Request(
    "http://test/api/agent/code/sessions/s/comment-threads/t1/resolve",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
  );
}

function resolveContext(sessionId = "s", threadId = "t1") {
  return { params: Promise.resolve({ sessionId, threadId }) };
}

function fileAnchor(overrides: Record<string, unknown> = {}) {
  return {
    kind: "file",
    path: "src/a.ts",
    startLine: 2,
    endLine: 3,
    excerpt: "const a = 1;",
    ...overrides,
  };
}

function responseAnchor(overrides: Record<string, unknown> = {}) {
  return {
    kind: "response",
    messageId: "msg-a1",
    startLine: 1,
    endLine: 1,
    excerpt: "answer",
    ...overrides,
  };
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values([
    { id: USER_ID, email: "comment-routes@example.com" },
    { id: OTHER_ID, email: "comment-routes-other@example.com" },
  ]);
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  await gateway.use();
  scenario = worker.use({
    responders: {
      sendPrompt: () => rpcStream([]),
      setCommentThreadResolved: (params) => {
        const p = params as { threadId?: string; resolved?: boolean };
        return rpcResult({ threadId: p.threadId, resolved: p.resolved });
      },
    },
  });
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: "s",
    project: "p",
  });
});

describe("POST /api/agent/code with forwardedProps.comments", () => {
  it("rejects invalid comment payloads with 400 before any worker call", async () => {
    const validAnchor = fileAnchor();
    const invalidCases: Array<{ name: string; comments: unknown }> = [
      { name: "non-array", comments: "nope" },
      { name: "null", comments: null },
      {
        name: "over 25 comments",
        comments: Array.from({ length: 26 }, () => ({
          threadId: "t1",
          text: "x",
        })),
      },
      { name: "non-object item", comments: [null] },
      { name: "missing text", comments: [{ threadId: "t1" }] },
      { name: "empty text", comments: [{ threadId: "t1", text: "" }] },
      { name: "whitespace text", comments: [{ threadId: "t1", text: "   " }] },
      { name: "non-string text", comments: [{ threadId: "t1", text: 42 }] },
      {
        name: "text over 8000 chars",
        comments: [{ threadId: "t1", text: "x".repeat(8001) }],
      },
      {
        name: "empty threadId",
        comments: [{ threadId: "", text: "hello" }],
      },
      {
        name: "non-string threadId",
        comments: [{ threadId: 7, text: "hello" }],
      },
      {
        name: "both threadId and anchor",
        comments: [{ threadId: "t1", anchor: validAnchor, text: "hello" }],
      },
      { name: "neither threadId nor anchor", comments: [{ text: "hello" }] },
      {
        name: "anchor not object",
        comments: [{ anchor: "file", text: "hello" }],
      },
      {
        name: "bad anchor kind",
        comments: [{ anchor: fileAnchor({ kind: "other" }), text: "hello" }],
      },
      {
        name: "startLine zero",
        comments: [{ anchor: fileAnchor({ startLine: 0, endLine: 1 }), text: "hello" }],
      },
      {
        name: "inverted lines",
        comments: [{ anchor: fileAnchor({ startLine: 4, endLine: 2 }), text: "hello" }],
      },
      {
        name: "non-integer line",
        comments: [{ anchor: fileAnchor({ startLine: 1.5, endLine: 2 }), text: "hello" }],
      },
      {
        name: "excerpt not string",
        comments: [{ anchor: fileAnchor({ excerpt: 42 }), text: "hello" }],
      },
      {
        name: "excerpt over 4000 chars",
        comments: [
          { anchor: fileAnchor({ excerpt: "x".repeat(4001) }), text: "hello" },
        ],
      },
      {
        name: "excerpt over 120 lines",
        comments: [
          {
            anchor: fileAnchor({
              excerpt: Array.from({ length: 121 }, () => "l").join("\n"),
            }),
            text: "hello",
          },
        ],
      },
      {
        name: "path traversal",
        comments: [
          { anchor: fileAnchor({ path: "../secret.ts" }), text: "hello" },
        ],
      },
      {
        name: "absolute path",
        comments: [
          { anchor: fileAnchor({ path: "/etc/passwd" }), text: "hello" },
        ],
      },
      {
        name: "path with backslash",
        comments: [
          { anchor: fileAnchor({ path: "src\\a.ts" }), text: "hello" },
        ],
      },
      {
        name: "response anchor missing messageId",
        comments: [
          {
            anchor: responseAnchor({ messageId: "" }),
            text: "hello",
          },
        ],
      },
    ];

    for (const testCase of invalidCases) {
      const res = await POST(
        makeRunRequest({
          forwardedProps: { comments: testCase.comments },
        }) as never,
      );
      expect(res.status, testCase.name).toBe(400);
      const body = (await res.json()) as { error?: unknown };
      expect(typeof body.error, testCase.name).toBe("string");
    }

    expect(sendPromptCalls()).toHaveLength(0);
    expect(scenario.calls).toHaveLength(0);
  });

  it("forwards valid reply, file-anchor and response-anchor comments to sendPrompt", async () => {
    const comments = [
      { threadId: "t1", text: "follow up" },
      { anchor: fileAnchor(), text: "why two states?" },
      { anchor: responseAnchor(), text: "is this accurate?" },
    ];

    const res = await POST(
      makeRunRequest({ forwardedProps: { comments } }) as never,
    );
    expect(res.status).toBe(200);
    await res.text();

    expect(sendPromptCalls()).toHaveLength(1);
    expect(
      (sendPromptCalls()[0]!.params as { comments?: unknown }).comments,
    ).toEqual(comments);
  });

  it("sends comments with an empty prompt and derives the label from the first comment", async () => {
    const comments = [
      {
        anchor: fileAnchor(),
        text: "First comment line\nsecond line",
      },
    ];

    const res = await POST(
      makeRunRequest({
        messages: [{ id: "u1", role: "user", content: "" }],
        forwardedProps: { comments },
      }) as never,
    );
    expect(res.status).toBe(200);
    await res.text();

    expect(sendPromptCalls()).toHaveLength(1);
    const params = sendPromptCalls()[0]!.params as {
      prompt?: string;
      comments?: unknown;
    };
    expect(params.prompt).toBe("");
    expect(params.comments).toEqual(comments);
    expect(await sessionLabel()).toBe("First comment line");
  });

  it("keeps the prompt-derived label when the first message has text and comments are present", async () => {
    const res = await POST(
      makeRunRequest({
        messages: [{ id: "u1", role: "user", content: "Review this please" }],
        forwardedProps: {
          comments: [{ anchor: fileAnchor(), text: "first comment" }],
        },
      }) as never,
    );
    expect(res.status).toBe(200);
    await res.text();

    expect(await sessionLabel()).toBe("Review this please");
  });
});

describe("POST /api/agent/code/sessions/[sessionId]/comment-threads/[threadId]/resolve", () => {
  it("answers 404 for another user's session and for an unknown session without calling the worker", async () => {
    await db.delete(codingAgentSessions);
    await db.insert(codingAgentSessions).values({
      userId: OTHER_ID,
      sessionId: "s",
      project: "p",
    });

    const otherUser = await POST_RESOLVE(
      makeResolveRequest({ resolved: true }) as never,
      resolveContext(),
    );
    expect(otherUser.status).toBe(404);
    expect(await otherUser.text()).toBe("Session not found");

    await db.delete(codingAgentSessions);
    const missing = await POST_RESOLVE(
      makeResolveRequest({ resolved: true }) as never,
      resolveContext(),
    );
    expect(missing.status).toBe(404);

    expect(resolveCalls()).toHaveLength(0);
  });

  it("rejects a body whose resolved is missing or not a boolean with 400 JSON", async () => {
    for (const body of [
      {},
      { resolved: "true" },
      { resolved: 1 },
      { resolved: null },
      "not-json",
    ]) {
      const res = await POST_RESOLVE(
        makeResolveRequest(body) as never,
        resolveContext(),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "resolved must be a boolean" });
    }
    expect(resolveCalls()).toHaveLength(0);
  });

  it("maps worker 404 and 409 to the same status with the worker's message", async () => {
    scenario = worker.use({
      responders: {
        setCommentThreadResolved: () =>
          rpcErrorReply(
            404,
            'Comment thread "t1" not found in the active session branch',
          ),
      },
    });
    let res = await POST_RESOLVE(
      makeResolveRequest({ resolved: true }) as never,
      resolveContext(),
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(
      'Comment thread "t1" not found in the active session branch',
    );

    scenario = worker.use({
      responders: {
        setCommentThreadResolved: () =>
          rpcErrorReply(
            409,
            "Cannot resolve a comment thread while the agent is running",
          ),
      },
    });
    res = await POST_RESOLVE(
      makeResolveRequest({ resolved: false }) as never,
      resolveContext(),
    );
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(
      "Cannot resolve a comment thread while the agent is running",
    );
  });

  it.each([true, false])(
    "forwards sessionId, project, threadId and resolved=%s and returns { threadId, resolved }",
    async (resolved) => {
      const res = await POST_RESOLVE(
        makeResolveRequest({ resolved }) as never,
        resolveContext("s", "t1"),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ threadId: "t1", resolved });
      expect(resolveCalls()).toHaveLength(1);
      expect(resolveCalls()[0]!.params).toEqual({
        sessionId: "s",
        project: "p",
        threadId: "t1",
        resolved,
      });
    },
  );
});
