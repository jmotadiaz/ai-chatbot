import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { rpcResult } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

vi.mock("server-only", () => ({}));

const hoisted = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    (handler: (user: { id: string }, req: Request, ctx: unknown) => Promise<Response>) =>
    (req: Request, ctx?: unknown) =>
      handler({ id: hoisted.userId }, req, ctx),
}));

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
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
import { GET as snapshotGet } from "@/app/(chat)/api/agent/code/sessions/[sessionId]/snapshot/route";

/**
 * The worker is substituted at its HTTP seam (ADR 0013): MSW answers
 * `POST <worker>/rpc`, the route, the `WorkerClient` and the session store run
 * for real on an in-memory PGlite database.
 */
const worker = setupWorkerHarness();

const SNAPSHOT = {
  messages: [],
  cursor: null,
  running: false,
  pending: { steering: [], followUp: [] },
};

let scenario: WorkerScenario;

function calls(method: string) {
  return scenario.calls.filter((call) => call.method === method);
}

function snapshotRequest(
  sessionId: string,
  query: { parentSessionId?: string; project?: string },
) {
  const params = new URLSearchParams();
  if (query.parentSessionId) params.set("parentSessionId", query.parentSessionId);
  if (query.project) params.set("project", query.project);
  const qs = params.toString();
  return new Request(
    `http://test/api/agent/code/sessions/${sessionId}/snapshot${qs ? `?${qs}` : ""}`,
  );
}

describe("GET /api/agent/code/sessions/[sessionId]/snapshot (Subagent branch)", () => {
  let db: Awaited<ReturnType<typeof setupTestDb>>;
  beforeAll(async () => {
    db = await setupTestDb();
    await db.insert(userTable).values([
      { id: "00000000-0000-0000-0000-00000000a001", email: "owner-a@example.com" },
      { id: "00000000-0000-0000-0000-00000000b002", email: "owner-b@example.com" },
    ]);
  });

  beforeEach(() => {
    scenario = worker.use({
      responders: {
        getSessionSnapshot: () => rpcResult(SNAPSHOT),
      },
    });
  });

  it("serves an owned session from its DB row and ignores the client-supplied project", async () => {
    hoisted.userId = "00000000-0000-0000-0000-00000000a001";
    const row = await createSession({
      userId: hoisted.userId,
      project: "alpha",
    });

    const res = await snapshotGet(
      snapshotRequest(row.sessionId, { project: "beta" }),
      { params: Promise.resolve({ sessionId: row.sessionId }) },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SNAPSHOT);
    // The worker is asked with the row's project, never the URL's.
    expect(calls("getSessionSnapshot")[0]!.params).toEqual({
      sessionId: row.sessionId,
      project: "alpha",
    });
  });

  it("serves a Subagent session presented with its parentSessionId", async () => {
    const owner = "00000000-0000-0000-0000-00000000a001";
    hoisted.userId = owner;
    const parent = await createSession({ userId: owner, project: "alpha" });

    const res = await snapshotGet(
      snapshotRequest("sub-1", {
        parentSessionId: parent.sessionId,
        project: "alpha",
      }),
      { params: Promise.resolve({ sessionId: "sub-1" }) },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SNAPSHOT);
    expect(calls("getSessionSnapshot")[0]!.params).toEqual({
      sessionId: "sub-1",
      project: "alpha",
      parentSessionId: parent.sessionId,
    });
  });

  it("derives the Subagent's project from the parent's row, ignoring the client's", async () => {
    const owner = "00000000-0000-0000-0000-00000000a001";
    hoisted.userId = owner;
    const parent = await createSession({ userId: owner, project: "alpha" });

    const res = await snapshotGet(
      snapshotRequest("sub-1", {
        parentSessionId: parent.sessionId,
        project: "totally-different",
      }),
      { params: Promise.resolve({ sessionId: "sub-1" }) },
    );

    expect(res.status).toBe(200);
    // The client's `project` param never reaches the worker: the parent's row
    // decides where the Subagent transcript lives.
    expect(calls("getSessionSnapshot")[0]!.params).toEqual({
      sessionId: "sub-1",
      project: "alpha",
      parentSessionId: parent.sessionId,
    });
  });

  it("answers 404 for a session with no row and no parentSessionId", async () => {
    hoisted.userId = "00000000-0000-0000-0000-00000000a001";

    const res = await snapshotGet(
      snapshotRequest("orphan-1", {}),
      { params: Promise.resolve({ sessionId: "orphan-1" }) },
    );

    expect(res.status).toBe(404);
    expect(calls("getSessionSnapshot")).toHaveLength(0);
  });

  it("answers 404 for a Subagent whose parent belongs to another user", async () => {
    // USER_B owns the parent; USER_A presents it. Fails closed before any
    // worker call: knowing both ids is not ownership.
    hoisted.userId = "00000000-0000-0000-0000-00000000a001";
    const foreignParent = await createSession({
      userId: "00000000-0000-0000-0000-00000000b002",
      project: "alpha",
    });

    const res = await snapshotGet(
      snapshotRequest("sub-1", {
        parentSessionId: foreignParent.sessionId,
        project: "alpha",
      }),
      { params: Promise.resolve({ sessionId: "sub-1" }) },
    );

    expect(res.status).toBe(404);
    expect(calls("getSessionSnapshot")).toHaveLength(0);
  });

  it("answers 404 for a Subagent whose parentSessionId has no row at all", async () => {
    hoisted.userId = "00000000-0000-0000-0000-00000000a001";

    const res = await snapshotGet(
      snapshotRequest("sub-1", {
        parentSessionId: "no-such-parent",
        project: "alpha",
      }),
      { params: Promise.resolve({ sessionId: "sub-1" }) },
    );

    expect(res.status).toBe(404);
    expect(calls("getSessionSnapshot")).toHaveLength(0);
  });
});
