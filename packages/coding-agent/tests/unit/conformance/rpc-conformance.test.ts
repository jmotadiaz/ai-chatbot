import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { startHttpTransport } = await import("../../../src/transports/http");
const { WorkerClient, WorkerRpcError, workerErrorDetails } = await import(
  "../../../src/client/worker-client"
);
const { SessionEventLog } = await import("../../../src/agui/event-log");
const { AguiEventType } = await import("../../../src/agui/agui-event");
const { createTestWorkerContext } = await import("../../helpers/test-context");
const { createCodingAgentWorkspace } = await import(
  "../../../src/workspace/create-coding-agent-workspace"
);
const { WORKER_SCENARIOS, WORKER_SCENARIO_NAMES } = await import(
  "../../../src/testing/scenario"
);
const { expectedHttpStatus, framesText, renderReply } = await import(
  "../../../src/testing/fixtures"
);

/**
 * Protocol conformance of the bridge↔worker seam (ADR 0016).
 *
 * Both halves live in this package, so this suite can hold them at once: the
 * REAL `startHttpTransport` on an ephemeral port, answering over a real socket
 * (including `writeFetchResponseToNode`'s framing), against the REAL
 * `WorkerClient`. Every scenario is a `WORKER_SCENARIOS` fixture, so the same
 * contract is rendered by the MSW adapter the Chatbot's tests consume.
 *
 * Scenarios are realized by putting the real worker in the state that produces
 * them — a seeded session whose queue is armed, a stale cursor epoch, a turn in
 * flight — never by calling `handleRpc` directly: a direct call would bypass
 * the status line and the socket, which is exactly where defects 1–3 lived.
 *
 * Runtime types (`status`, `id`, `code`, stream shape) are the contract here.
 * The shared TypeScript types cannot catch an inverted `id` or an error body
 * framed as a stream; this suite is what does.
 */

type FixtureName = (typeof WORKER_SCENARIO_NAMES)[number];

let tmp: string;
let baseUrl: string;
let ctx: ReturnType<typeof createTestWorkerContext>;
let workspace: ReturnType<typeof createCodingAgentWorkspace>;
let server: ReturnType<typeof startHttpTransport>;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "rpc-conformance-"));

  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const { port } = reservation.address() as AddressInfo;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  baseUrl = `http://127.0.0.1:${port}`;

  ctx = createTestWorkerContext({ artifactsDir: path.join(tmp, "artifacts") });
  // Explicit workspace injection: the sandbox config is frozen into the
  // instance instead of being registered process-wide (ADR 0017).
  workspace = createCodingAgentWorkspace(ctx.workerConfig);
  server = startHttpTransport({ port, host: "127.0.0.1", workspace });
  await new Promise<void>((resolve) => server.once("listening", resolve));
});

afterAll(async () => {
  server?.close();
  ctx?.cleanup();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  workspace.getSessionRegistry().clear();
});

/**
 * A Pi session shaped like the real one, driven by the test: `prompt()` emits
 * the events the translator turns into the AG-UI stream.
 */
function seedPromptSession(sessionId: string, events: Array<Record<string, unknown>>) {
  const listeners = new Set<(event: unknown) => void>();
  const session = {
    messages: [],
    isStreaming: false,
    thinkingLevel: "off",
    model: { provider: "model-gateway", id: "basicChat" },
    getAvailableThinkingLevels: () => ["off"],
    setThinkingLevel: () => {},
    setModel: async () => {},
    subscribe: (listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prompt: async () => {
      for (const event of events) {
        for (const listener of [...listeners]) listener(event);
      }
    },
    resourceLoader: {
      getSkills: () => ({ skills: [] }),
      getExtensions: () => ({ extensions: [] }),
      getAppendSystemPrompt: () => [],
    },
    systemPrompt: "",
  };
  workspace.getSessionRegistry().set(sessionId, {
    sessionId,
    project: "p",
    runtime: { session } as never,
    eventLog: new SessionEventLog(),
  } as never);
  return session;
}

/** A session with a turn in flight and one queue slot already armed. */
function seedBusySession(sessionId: string) {
  const followUpMessages = ["first instruction"];
  const session = {
    isStreaming: true,
    followUp: vi.fn(async () => "queued" as const),
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [...followUpMessages],
  };
  workspace.getSessionRegistry().set(sessionId, {
    sessionId,
    project: "p",
    runtime: { session } as never,
    eventLog: new SessionEventLog(),
    activeRun: {
      runId: "r1",
      startSeq: 1,
      unsubscribe: () => {},
      sawTerminal: false,
    },
  } as never);
  return session;
}

/** A session with in-memory state but no turn (its log has its own epoch). */
function seedIdleSession(sessionId: string) {
  workspace.getSessionRegistry().set(sessionId, {
    sessionId,
    project: "p",
    runtime: { session: { isStreaming: false } } as never,
    eventLog: new SessionEventLog(),
  } as never);
}

/** A session whose turn is running: a Message Edit must be rejected. */
function seedRunningSession(sessionId: string) {
  workspace.getSessionRegistry().set(sessionId, {
    sessionId,
    project: "p",
    runtime: { session: { isStreaming: true } } as never,
    eventLog: new SessionEventLog(),
  } as never);
}

/** A session with one projected comment thread, optionally with a Turn in flight. */
function seedCommentThreadSession(
  sessionId: string,
  options: { running: boolean },
) {
  const branch: Array<Record<string, unknown>> = [
    {
      type: "message",
      id: "e-u1",
      parentId: null,
      message: {
        role: "user",
        content: "seed",
        messageId: "pk-u1",
        commentInputs: [
          {
            threadId: "t_comment_1",
            messageId: "cm-1",
            anchor: {
              kind: "file",
              path: "src/a.ts",
              startLine: 1,
              endLine: 1,
              excerpt: "const a = 1;",
            },
            text: "why?",
            timestamp: 1000,
          },
        ],
      },
    },
  ];
  const sessionManager = {
    getBranch: () => branch,
    appendCustomEntry: (customType: string, data: unknown) => {
      branch.push({
        type: "custom",
        id: `e-custom-${branch.length}`,
        parentId: branch[branch.length - 1]?.id ?? null,
        customType,
        data,
      });
    },
  };
  workspace.getSessionRegistry().set(sessionId, {
    sessionId,
    project: "p",
    runtime: {
      session: {
        messages: [],
        isStreaming: options.running,
        sessionManager,
      },
    } as never,
    eventLog: new SessionEventLog(),
  } as never);
}

const HAPPY_RUN_EVENTS = [
  { type: "agent_start" },
  {
    type: "tool_execution_start",
    toolCallId: "tool-call-1",
    toolName: "bash",
  },
  {
    type: "tool_execution_end",
    toolCallId: "tool-call-1",
    toolName: "bash",
    result: "README.md",
  },
  { type: "message_start", message: { role: "assistant" } },
  {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "There is one file." },
  },
  { type: "message_end", message: { role: "assistant" } },
  { type: "agent_end", willRetry: false, messages: [] },
];

/**
 * How each scenario is realized on the real worker. Exhaustive over the fixture
 * names on purpose: adding a contract scenario without teaching the transport
 * how to produce it does not compile.
 */
const REALIZE = {
  "happy-run-with-tools": () => seedPromptSession("fixture-session", HAPPY_RUN_EVENTS),
  "queue-conflict": () => seedBusySession("busy-session"),
  "epoch-mismatch": () => seedIdleSession("restarted-session"),
  "session-not-found": () => undefined,
  "message-edit-rejected": () => seedRunningSession("running-session"),
  "comment-thread-resolved": () =>
    seedCommentThreadSession("comment-thread-session", { running: false }),
  "comment-thread-resolve-conflict": () =>
    seedCommentThreadSession("comment-thread-running-session", { running: true }),
} satisfies Record<FixtureName, () => unknown>;

type ClientMethod =
  | "sendPrompt"
  | "connectToSession"
  | "followUp"
  | "setCommentThreadResolved";

/** Drives the real client with the fixture's own request. */
async function callClient(
  client: InstanceType<typeof WorkerClient>,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const target = client as unknown as Record<
    ClientMethod,
    (input: Record<string, unknown>) => Promise<unknown>
  >;
  const call = target[method as ClientMethod];
  if (typeof call !== "function") {
    throw new Error(`The conformance suite has no client method for ${method}`);
  }
  return call.call(client, params);
}

async function rawRpc(method: string, params: Record<string, unknown>, id: number) {
  return fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id }),
  });
}

interface WireLine {
  epoch?: string;
  seq: number;
  event: { type: string; [key: string]: unknown };
}

function parseStream(text: string): WireLine[] {
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as WireLine);
}

describe.each(WORKER_SCENARIO_NAMES)("conformance: %s", (name) => {
  const fixture = WORKER_SCENARIOS[name];

  beforeEach(() => {
    REALIZE[name]();
  });

  it("frames the answer with the status the protocol guarantees, over real HTTP", async () => {
    const res = await rawRpc(fixture.request.method, fixture.request.params, 42);

    expect(res.status).toBe(expectedHttpStatus(fixture.answer));

    if (fixture.answer.kind === "stream") {
      expect(res.headers.get("content-type")).toContain("application/x-ndjson");
      const lines = parseStream(await res.text());
      expect(lines.length).toBeGreaterThan(0);
      expect(lines[0]!.event.type).toBe(AguiEventType.RUN_STARTED);
      expect([AguiEventType.RUN_FINISHED, AguiEventType.RUN_ERROR]).toContain(
        lines.at(-1)!.event.type,
      );
      return;
    }

    expect(res.headers.get("content-type")).toContain("application/json");
    // The transport's own rendering must equal the toolkit's: one framing, not
    // two implementations that agree by accident.
    const expected = renderReply(42, fixture.answer);
    expect(await res.json()).toEqual(expected.body);
    // The id the client sent comes back: an inverted or dropped `id` is
    // type-safe and only observable here.
    expect((await rawRpc(fixture.request.method, fixture.request.params, 7)).status).toBe(
      res.status,
    );
  });

  it("behaves as the protocol says through the real WorkerClient", async () => {
    const client = new WorkerClient(baseUrl);

    if (fixture.answer.kind === "result") {
      const result = await callClient(client, fixture.request.method, fixture.request.params);
      expect(result).toEqual(fixture.answer.result);
      return;
    }

    if (fixture.answer.kind === "error") {
      const err = await callClient(
        client,
        fixture.request.method,
        fixture.request.params,
      ).then(
        () => {
          throw new Error("expected the client to reject");
        },
        (error: unknown) => error,
      );

      expect(err).toBeInstanceOf(WorkerRpcError);
      expect(workerErrorDetails(err)).toEqual({
        code: fixture.answer.code,
        message: fixture.answer.message,
      });
      return;
    }

    const stream = (await callClient(
      client,
      fixture.request.method,
      fixture.request.params,
    )) as ReadableStream<Uint8Array>;
    const lines = parseStream(await new Response(stream).text());

    // Shape of the stream the client hands to the BFF relay: logged AG-UI
    // events, seq-stamped, opened by RUN_STARTED and closed by a terminal.
    expect(lines.length).toBeGreaterThan(0);
    for (const [index, line] of lines.entries()) {
      expect(typeof line.event.type).toBe("string");
      expect(line.seq).toBeGreaterThan(0);
      if (index > 0) expect(line.seq).toBeGreaterThan(lines[index - 1]!.seq);
    }
    expect(lines[0]!.event.type).toBe(AguiEventType.RUN_STARTED);
    expect([AguiEventType.RUN_FINISHED, AguiEventType.RUN_ERROR]).toContain(
      lines.at(-1)!.event.type,
    );

    // The fixture's declared event sequence is a subsequence of the real one:
    // the scenario's promise (a tool ran and answered text) holds in the real
    // stream, not only in the rendered fixture.
    const expectedTypes = framesText(
      fixture.answer.frames,
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as WireLine).event.type);
    let cursor = 0;
    for (const type of lines.map((line) => line.event.type)) {
      if (type === expectedTypes[cursor]) cursor += 1;
    }
    expect(cursor).toBe(expectedTypes.length);
  });
});

describe("conformance: the transport never frames a failure as a success", () => {
  it("keeps its single code→status invariant for every error scenario", async () => {
    for (const name of WORKER_SCENARIO_NAMES) {
      const fixture = WORKER_SCENARIOS[name];
      if (fixture.answer.kind !== "error") continue;
      workspace.getSessionRegistry().clear();
      REALIZE[name]();

      const res = await rawRpc(fixture.request.method, fixture.request.params, 1);

      expect(res.status, name).toBe(expectedHttpStatus(fixture.answer));
      expect(res.status, name).not.toBe(200);
      const body = (await res.json()) as { jsonrpc: string; id: number; error: { code: number } };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBe(1);
      expect(body.error.code).toBe(fixture.answer.code);
    }
  });

  it("answers a prompt for an unknown session with 404 instead of an empty 200 stream", async () => {
    const res = await rawRpc("sendPrompt", { sessionId: "nope", prompt: "hi" }, 9);

    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toMatchObject({ id: 9, error: { code: 404 } });
  });

  it("keeps serving after rejecting a pre-stream failure", async () => {
    workspace.getSessionRegistry().clear();
    REALIZE["epoch-mismatch"]();

    const rejected = await rawRpc(
      "connectToSession",
      WORKER_SCENARIOS["epoch-mismatch"].request.params,
      1,
    );
    const healthy = await rawRpc("getSessionStatus", { sessionId: "restarted-session" }, 2);

    expect(rejected.status).toBe(409);
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toMatchObject({ id: 2, result: { running: false } });
  });
});

describe("conformance: getSessionSnapshot carries JSON-serializable turnFiles", () => {
  it("projects persisted custom(turn_files) entries over real HTTP through WorkerClient", async () => {
    const branch = [
      {
        type: "message",
        id: "e-u1",
        parentId: null,
        message: { role: "user", content: "edit app", messageId: "pk-u1" },
      },
      {
        type: "message",
        id: "e-a1",
        parentId: "e-u1",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Updated app.ts" }],
          messageId: "pk-a1",
        },
      },
      {
        type: "custom",
        id: "e-tf1",
        parentId: "e-a1",
        customType: "turn_files",
        data: {
          runId: "r-1",
          assistantMessageId: "pk-a1",
          files: [{ path: "src/app.ts", status: "modified" }],
        },
      },
    ];
    workspace.getSessionRegistry().set("snap-turn-files", {
      sessionId: "snap-turn-files",
      project: "p",
      runtime: {
        session: {
          messages: [],
          isStreaming: false,
          sessionManager: { getBranch: () => branch },
        },
      } as never,
      eventLog: new SessionEventLog(),
    } as never);

    const client = new WorkerClient(baseUrl);
    const snapshot = await client.getSessionSnapshot({ sessionId: "snap-turn-files" });
    expect(snapshot.turnFiles).toEqual({
      "pk-a1": [{ path: "src/app.ts", status: "modified" }],
    });
    expect(snapshot.messages.map((m) => m.id)).toEqual(["pk-u1", "pk-a1"]);

    // Unknown session degrades cleanly with empty turnFiles record (matching DEFAULT_SNAPSHOT).
    const missing = await client.getSessionSnapshot({ sessionId: "unknown-session" });
    expect(missing.turnFiles).toEqual({});
  });
});

describe("conformance: getSessionSnapshot carries JSON-serializable commentThreads", () => {
  it("projects comment threads and their resolution state over real HTTP through WorkerClient", async () => {
    const branch = [
      {
        type: "message",
        id: "e-u1",
        parentId: null,
        message: {
          role: "user",
          content: "review",
          messageId: "pk-u1",
          commentInputs: [
            {
              threadId: "t-1",
              messageId: "cm-1",
              anchor: {
                kind: "file",
                path: "src/a.ts",
                startLine: 2,
                endLine: 3,
                excerpt: "const a = 1;",
              },
              text: "why two states?",
              timestamp: 1000,
            },
          ],
        },
      },
      {
        type: "custom",
        id: "e-c1",
        parentId: "e-u1",
        customType: "comment_thread_resolved",
        data: { threadId: "t-1", resolved: true },
      },
    ];
    workspace.getSessionRegistry().set("snap-comment-threads", {
      sessionId: "snap-comment-threads",
      project: "p",
      runtime: {
        session: {
          messages: [],
          isStreaming: false,
          sessionManager: { getBranch: () => branch },
        },
      } as never,
      eventLog: new SessionEventLog(),
    } as never);

    const client = new WorkerClient(baseUrl);
    const snapshot = await client.getSessionSnapshot({ sessionId: "snap-comment-threads" });
    expect(snapshot.commentThreads).toEqual([
      {
        id: "t-1",
        anchor: {
          kind: "file",
          path: "src/a.ts",
          startLine: 2,
          endLine: 3,
          excerpt: "const a = 1;",
        },
        resolved: true,
        messages: [
          {
            id: "cm-1",
            author: "user",
            text: "why two states?",
            userMessageId: "pk-u1",
            timestamp: 1000,
          },
        ],
      },
    ]);
    expect(snapshot.activeTurnThreadIds).toEqual([]);
    expect(JSON.parse(JSON.stringify(snapshot.commentThreads))).toEqual(
      snapshot.commentThreads,
    );

    const missing = await client.getSessionSnapshot({ sessionId: "unknown-session" });
    expect(missing.commentThreads).toEqual([]);
    expect(missing.activeTurnThreadIds).toEqual([]);
  });
});
