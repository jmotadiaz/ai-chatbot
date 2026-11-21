import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { createGatewayScenario } from "@ai-chatbot/model-gateway-testing";
import { startGatewayServer } from "@ai-chatbot/model-gateway-testing/server";
import type { GatewayServer } from "@ai-chatbot/model-gateway-testing/server";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
  setTraceSessionId: () => {},
  runWithTraceContext: (_ctx: unknown, fn: () => Promise<unknown>) => fn(),
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

const { startHttpTransport } = await import("../../../src/transports/http");
const { sessionRegistry } = await import("../../../src/session/session-registry");
const { SessionEventLog } = await import("../../../src/agui/event-log");
const { createTestWorkerContext } = await import("../../helpers/test-context");
const { resetWorkerRuntimeConfigForTests } = await import(
  "../../../src/runtime/runtime-overrides"
);

let tmp: string;
let baseUrl: string;
let ctx: ReturnType<typeof createTestWorkerContext>;
let server: ReturnType<typeof startHttpTransport>;
let gateway: GatewayServer;

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "stream-error-server-"));

  gateway = await startGatewayServer(createGatewayScenario({ catalog: { public: [] } }));
  const gatewayUrl = gateway.url;

  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const { port } = reservation.address() as AddressInfo;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  baseUrl = `http://127.0.0.1:${port}`;

  ctx = createTestWorkerContext({
    gatewayUrl,
    apiKey: "test-gateway-key",
    artifactsDir: path.join(tmp, "artifacts"),
  });
  server = startHttpTransport({ port, host: "127.0.0.1", runtimeConfig: ctx.workerConfig });
  await new Promise<void>((resolve) => server.once("listening", resolve));
});

afterAll(async () => {
  server?.close();
  await gateway?.close();
  resetWorkerRuntimeConfigForTests();
  ctx?.cleanup();
  await rm(tmp, { recursive: true, force: true });
});

async function rpc(payload: unknown) {
  return fetch(`${baseUrl}/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

/** The worker must stay healthy for every framing it can answer. */
async function expectServerHealthy() {
  const pingRes = await rpc({
    jsonrpc: "2.0",
    method: "getAvailableModels",
    id: 99,
  });
  expect(pingRes.status).toBe(200);
  const data = (await pingRes.json()) as { result?: { models: unknown[] } };
  expect(data.result).toBeDefined();
}

/**
 * Two framings of the same seam, and the boundary between them (ADR 0016):
 *
 * 1. A setup failure — validation, a missing session, a stale cursor epoch —
 *    is answered **before** the stream exists: JSON-RPC error body over a real
 *    HTTP status, on an intact socket.
 * 2. A failure after the stream has started cannot change the status any more;
 *    the transport ends the socket and the worker keeps serving.
 */
describe("HTTP transport error framing", () => {
  it("answers a stale cursor epoch with a 409 JSON-RPC body instead of a destroyed socket", async () => {
    sessionRegistry.set("test-session-1", {
      sessionId: "test-session-1",
      project: "p",
      runtime: { session: {} } as never,
      eventLog: new SessionEventLog(),
    });

    let fetchError: unknown;
    let status = 0;
    let body: { jsonrpc?: string; error?: { code: number; message: string } } = {};
    try {
      const res = await rpc({
        jsonrpc: "2.0",
        method: "connectToSession",
        params: {
          sessionId: "test-session-1",
          epoch: "mismatched-stale-epoch",
          afterSeq: 0,
        },
        id: 1,
      });
      status = res.status;
      expect(res.headers.get("content-type")).toContain("application/json");
      body = (await res.json()) as typeof body;
    } catch (err) {
      fetchError = err;
    }

    expect(fetchError).toBeUndefined();
    expect(status).toBe(409);
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error).toEqual({ code: 409, message: "Cursor epoch mismatch" });

    await expectServerHealthy();
  });

  it("answers a failure raised while the stream is being built as a JSON-RPC error, not a truncated 200", async () => {
    // `start()` runs synchronously inside the ReadableStream constructor, so a
    // failure there is still raised before any status line exists. The framing
    // rule holds at this edge too: a JSON-RPC error with its real status.
    const eventLog = new SessionEventLog();
    sessionRegistry.set("test-session-2", {
      sessionId: "test-session-2",
      project: "p",
      runtime: { session: { isStreaming: false } } as never,
      eventLog: {
        epoch: eventLog.epoch,
        lastSeq: 0,
        replayAfter: () => ({ prelude: [], events: [] }),
        subscribe: () => {
          throw new Error("subscribe exploded before the response was sent");
        },
      },
    });

    const res = await rpc({
      jsonrpc: "2.0",
      method: "connectToSession",
      params: { sessionId: "test-session-2", epoch: eventLog.epoch, afterSeq: 0 },
      id: 2,
    });

    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as { error?: { code: number } };
    expect(body.error?.code).toBe(-32603);

    await expectServerHealthy();
  });
});
