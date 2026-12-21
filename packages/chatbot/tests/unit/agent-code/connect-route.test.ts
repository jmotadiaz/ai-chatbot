/* eslint-disable @typescript-eslint/no-explicit-any */
import { EventType } from "@ag-ui/client";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { RpcErrorCode } from "coding-agent/protocol";
import { loggedFrames, rpcErrorReply, rpcStream } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

const { USER_ID, tracingState } = vi.hoisted(() => ({
  USER_ID: "00000000-0000-0000-0000-00000000a11c",
  tracingState: {
    enabled: false,
    sinkOpts: [] as Array<{ runId: string; truncate?: boolean }>,
  },
}));

vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    <T>(handler: T) =>
    async (req: Request, ctx?: unknown) =>
      (handler as never as (
        user: { id: string },
        req: Request,
        ctx: unknown,
      ) => Promise<Response>)({ id: USER_ID }, req, ctx),
}));

vi.mock("tracing", () => ({
  isTracingEnabled: () => tracingState.enabled,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
  FileTraceSink: class {
    constructor(opts: { runId: string; truncate?: boolean }) {
      tracingState.sinkOpts.push(opts);
    }
    async open() {}
    async close() {}
    write() {}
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

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { POST } from "@/app/(chat)/api/agent/code/connect/route";
import { CODING_AGENT_CURSOR_EVENT } from "@/lib/features/code/agui-stream-relay";

/**
 * The worker is substituted at its HTTP seam (ADR 0016): MSW answers
 * `POST <worker>/rpc` and the route, the `WorkerClient` and the SSE relay run
 * for real. The stale-cursor answer is the worker's own pre-stream `409`
 * (`Cursor epoch mismatch`), so the route's cursor reset is exercised against
 * the wire it will actually see — not against a thrown stub exception whose
 * wording the test itself chose.
 */
const worker = setupWorkerHarness();

const state = {
  /** The worker's logged AG-UI events; the frames are stamped from seq 8. */
  events: [] as Array<{ type: string; [k: string]: any }>,
  epochMismatch: false,
};

let scenario: WorkerScenario;

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

function parseSseEvents(text: string): Array<{ type: string; [k: string]: any }> {
  return text
    .split("\n\n")
    .filter((s) => s.startsWith("data: "))
    .map((s) => JSON.parse(s.replace(/^data: /, "")) as { type: string; [k: string]: any });
}

function makeRequest(forwardedProps?: { afterSeq?: number; epoch?: string }) {
  return new Request("http://test/api/agent/code/connect", {
    method: "POST",
    body: JSON.stringify({
      threadId: "t1",
      runId: "connect-run",
      context: [
        { description: "project", value: "p" },
        { description: "sessionId", value: "s" },
      ],
      forwardedProps: forwardedProps ?? { afterSeq: 0, epoch: "worker-epoch" },
      messages: [],
    }),
  });
}

async function parseJsonBody(res: Response) {
  return JSON.parse(await res.text()) as { error: string };
}

let db: Awaited<ReturnType<typeof setupTestDb>>;

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "connect-route@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  // The connect route authorizes through the guardian against the real store:
  // the connect request below addresses session "s" of project "p".
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: "s",
    project: "p",
  });
  state.events = [];
  state.epochMismatch = false;
  tracingState.enabled = false;
  tracingState.sinkOpts = [];
  scenario = worker.use({
    responders: {
      connectToSession: () =>
        state.epochMismatch
          ? // The wording is deliberately unlike the route's own copy, so this
            // test fails if the route goes back to matching message text.
            rpcErrorReply(RpcErrorCode.CURSOR_EPOCH_MISMATCH, "worker restarted: log epoch changed")
          : rpcStream(loggedFrames(state.events, { startSeq: 8, epoch: "worker-epoch" })),
    },
  });
});

describe("POST /api/agent/code/connect", () => {
  it("emits a synthetic RUN_STARTED, relays logged AG-UI events, and advances cursor", async () => {
    // A cursor only ever comes from getSessionSnapshot, whose seq always
    // points past any run-start artifacts, so the worker's replay never
    // contains a RUN_STARTED or MESSAGES_SNAPSHOT for the client to skip.
    state.events = [
      {
        type: EventType.TEXT_MESSAGE_CHUNK,
        messageId: "m1",
        role: "assistant",
        delta: "hello",
      },
      {
        type: EventType.RUN_FINISHED,
        threadId: "s",
        runId: "worker-run",
      },
    ];

    const res = await POST(
      makeRequest({ afterSeq: 7, epoch: "worker-epoch" }) as never,
    );
    expect(res.status).toBe(200);

    const events = parseSseEvents(await res.text());

    expect(calls("connectToSession")[0]!.params).toEqual(
      expect.objectContaining({ sessionId: "s", afterSeq: 7, epoch: "worker-epoch" }),
    );
    expect(events[0]).toEqual(
      expect.objectContaining({
        type: EventType.RUN_STARTED,
        threadId: "s",
        runId: "connect-run",
      }),
    );
    expect(events[1]).toEqual(
      expect.objectContaining({
        type: EventType.TEXT_MESSAGE_CHUNK,
        messageId: "m1",
        delta: "hello",
      }),
    );
    expect(events[2]).toEqual(
      expect.objectContaining({
        type: EventType.CUSTOM,
        name: CODING_AGENT_CURSOR_EVENT,
        value: { seq: 8, epoch: "worker-epoch" },
      }),
    );
    expect(events[3]).toEqual(
      expect.objectContaining({
        type: EventType.CUSTOM,
        name: CODING_AGENT_CURSOR_EVENT,
        value: { seq: 9, epoch: "worker-epoch", terminal: true },
      }),
    );
    expect(events[4]).toEqual(
      expect.objectContaining({
        type: EventType.RUN_FINISHED,
        threadId: "s",
        runId: "worker-run",
      }),
    );
    expect(events[5]).toBeUndefined();
  });

  it("finishes the synthetic connect run when worker has no events to replay", async () => {
    const res = await POST(makeRequest() as never);
    const events = parseSseEvents(await res.text());

    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.RUN_FINISHED,
    ]);
  });

  it("never forwards a modelId when initializing the session on connect", async () => {
    // Reconnecting a stream must not change the session's model: the worker
    // keeps (or restores from the Pi session file) the model already in use.
    const res = await POST(makeRequest() as never);
    await res.text();

    expect(calls("initializeSession")).toHaveLength(1);
    expect(calls("initializeSession")[0]!.params).not.toHaveProperty("modelId");
  });

  it("returns 400 when afterSeq is missing", async () => {
    const res = await POST(makeRequest({ epoch: "worker-epoch" }) as never);

    expect(res.status).toBe(400);
    expect(await parseJsonBody(res)).toEqual({ error: "afterSeq is required" });
  });

  it("returns 400 when epoch is missing", async () => {
    const res = await POST(makeRequest({ afterSeq: 0 }) as never);

    expect(res.status).toBe(400);
    expect(await parseJsonBody(res)).toEqual({ error: "epoch is required" });
  });

  it("answers a stale cursor epoch with 409 so the client resets its cursor", async () => {
    state.epochMismatch = true;

    const res = await POST(
      makeRequest({ afterSeq: 0, epoch: "stale-epoch" }) as never,
    );

    // A pre-stream failure, not a truncated SSE body: the client must be able
    // to tell "start over from a fresh snapshot" from "the run errored".
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).not.toContain("text/event-stream");
    expect(await res.text()).toBe("Cursor reset required");
  });

  it("opens FileTraceSink with truncate: false so client.connect.start is preserved", async () => {
    tracingState.enabled = true;

    const res = await POST(makeRequest() as never);
    await res.text();

    expect(tracingState.sinkOpts).toEqual([
      { runId: "connect-run", truncate: false },
    ]);
  });
});
