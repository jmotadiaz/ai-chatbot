/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { EventType } from "@ag-ui/client";
import { RpcErrorCode } from "coding-agent/protocol";
import { loggedFrames, rpcErrorReply, rpcStream } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("server-only", () => ({}));

const hoisted = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    (handler: (user: { id: string }, req: Request) => Promise<Response>) =>
    (req: Request) =>
      handler({ id: hoisted.userId }, req),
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

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { createSession } from "@/lib/features/code/session-store";
import { user as userTable } from "@/lib/infrastructure/db/schema";
import { POST as connectPost } from "@/app/(chat)/api/agent/code/connect/route";
import { CODING_AGENT_CURSOR_EVENT } from "@/lib/features/code/agui-stream-relay";

/**
 * The worker is substituted at its HTTP seam (ADR 0013): MSW answers
 * `POST <worker>/rpc`, the route, the `WorkerClient` and the SSE relay run for
 * real on an in-memory PGlite database.
 */
const worker = setupWorkerHarness();

const OWNER_A = "00000000-0000-0000-0000-00000000a001";
const OWNER_B = "00000000-0000-0000-0000-00000000b002";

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

/** The exact body `use-coding-agent` sends on a reconnect: context entries
 * carry project/sessionId/parentSessionId; forwardedProps carry the cursor. */
function connectRequest(opts: {
  sessionId: string;
  project?: string;
  parentSessionId?: string;
  afterSeq?: number;
  epoch?: string;
}) {
  return new Request("http://test/api/agent/code/connect", {
    method: "POST",
    body: JSON.stringify({
      threadId: opts.sessionId,
      runId: "connect-run",
      context: [
        { description: "project", value: opts.project ?? "alpha" },
        { description: "sessionId", value: opts.sessionId },
        ...(opts.parentSessionId
          ? [{ description: "parentSessionId", value: opts.parentSessionId }]
          : []),
      ],
      forwardedProps: {
        afterSeq: opts.afterSeq ?? 8,
        epoch: opts.epoch ?? "worker-epoch",
      },
      messages: [],
    }),
  });
}

describe("POST /api/agent/code/connect (Subagent branch)", () => {
  let db: Awaited<ReturnType<typeof setupTestDb>>;
  beforeAll(async () => {
    db = await setupTestDb();
    await db.insert(userTable).values([
      { id: OWNER_A, email: "owner-a@example.com" },
      { id: OWNER_B, email: "owner-b@example.com" },
    ]);
  });

  beforeEach(() => {
    scenario = worker.use({
      responders: {
        connectToSession: (params: any) =>
          params.epoch === "stale-epoch"
            ? rpcErrorReply(
                RpcErrorCode.CURSOR_EPOCH_MISMATCH,
                "worker restarted: log epoch changed",
              )
            : rpcStream(
                loggedFrames(
                  [
                    { type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m1", role: "assistant", delta: "hello" },
                    { type: EventType.RUN_FINISHED, threadId: "sub-1", runId: "worker-run" },
                  ],
                  { startSeq: 8, epoch: "worker-epoch" },
                ),
              ),
      },
    });
  });

  it("relays the parent-guarded reconnect stream without initializing the session", async () => {
    hoisted.userId = OWNER_A;
    const parent = await createSession({ userId: OWNER_A, project: "alpha" });

    const res = await connectPost(
      connectRequest({
        sessionId: "sub-1",
        parentSessionId: parent.sessionId,
      }) as never,
    );
    expect(res.status).toBe(200);

    const events = parseSseEvents(await res.text());
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_CHUNK,
      EventType.CUSTOM,
      EventType.CUSTOM,
      EventType.RUN_FINISHED,
    ]);
    expect(events[0]).toEqual(
      expect.objectContaining({ threadId: "sub-1", runId: "connect-run" }),
    );
    expect(events[2]!.name).toBe(CODING_AGENT_CURSOR_EVENT);

    expect(calls("connectToSession")[0]!.params).toEqual(
      expect.objectContaining({
        sessionId: "sub-1",
        afterSeq: 8,
        epoch: "worker-epoch",
        parentSessionId: parent.sessionId,
      }),
    );
    // A Subagent reconnect never re-initializes (and never touches) the row
    // the parent owns.
    expect(calls("initializeSession")).toHaveLength(0);
  });

  it("answers a stale cursor epoch with 409 so the client resets its cursor", async () => {
    hoisted.userId = OWNER_A;
    const parent = await createSession({ userId: OWNER_A, project: "alpha" });

    const res = await connectPost(
      connectRequest({
        sessionId: "sub-1",
        parentSessionId: parent.sessionId,
        afterSeq: 0,
        epoch: "stale-epoch",
      }) as never,
    );

    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).not.toContain("text/event-stream");
    expect(await res.text()).toBe("Cursor reset required");
  });

  it("answers 404 for a session with no row and no parentSessionId", async () => {
    hoisted.userId = OWNER_A;

    const res = await connectPost(connectRequest({ sessionId: "orphan-1" }) as never);

    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Session not found");
    expect(calls("connectToSession")).toHaveLength(0);
  });

  it("answers 404 for a Subagent whose parent belongs to another user", async () => {
    // USER_B owns the parent; USER_A presents it. Fails closed before any
    // worker call: knowing both ids is not ownership.
    hoisted.userId = OWNER_A;
    const foreignParent = await createSession({ userId: OWNER_B, project: "alpha" });

    const res = await connectPost(
      connectRequest({
        sessionId: "sub-1",
        parentSessionId: foreignParent.sessionId,
      }) as never,
    );

    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Session not found");
    expect(calls("connectToSession")).toHaveLength(0);
  });

  it("answers 404 for a Subagent whose parentSessionId has no row at all", async () => {
    hoisted.userId = OWNER_A;

    const res = await connectPost(
      connectRequest({ sessionId: "sub-1", parentSessionId: "no-such-parent" }) as never,
    );

    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Session not found");
    expect(calls("connectToSession")).toHaveLength(0);
  });
});
