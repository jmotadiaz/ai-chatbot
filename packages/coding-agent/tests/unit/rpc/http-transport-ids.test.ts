import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
  setTraceSessionId: () => {},
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

const { handleRpc } = await import("../../../src/transports/http");
import { sessionRegistry } from "../../../src/session/session-registry";

beforeEach(() => {
  sessionRegistry.clear();
});

/**
 * JSON-RPC 2.0 id contract of `handleRpc`: every error response either echoes
 * the id of the request that caused it, or answers `id: null` when the id
 * cannot be determined (the body never parsed).
 *
 * These tests pin the framing only. They do not assert status codes or error
 * codes beyond what identifies the path under test; both are framing concerns
 * owned by other tickets.
 */
type JsonRpcBody = {
  jsonrpc: string;
  id?: number | null;
  result?: unknown;
  error?: { code: number; message: string };
};

async function rpc(request: unknown) {
  const res = await handleRpc(JSON.stringify(request));
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcBody;
}

describe("handleRpc response ids", () => {
  it("a sendPrompt validation error echoes the request id", async () => {
    const body = await rpc({
      jsonrpc: "2.0",
      method: "sendPrompt",
      params: {
        sessionId: "s1",
        prompt: "hello",
        branchFromMessageId: 42,
      },
      id: 77,
    });
    expect(body.error?.code).toBe(-32602);
    expect(body.id).toBe(77);
    expect(body.result).toBeUndefined();
  });

  it("a connectToSession validation error echoes the request id", async () => {
    const body = await rpc({
      jsonrpc: "2.0",
      method: "connectToSession",
      params: { sessionId: "s1" },
      id: 12,
    });
    expect(body.error?.code).toBe(-32602);
    expect(body.id).toBe(12);
  });

  it("an unknown method echoes the request id", async () => {
    const body = await rpc({
      jsonrpc: "2.0",
      method: "doesNotExist",
      params: {},
      id: 34,
    });
    expect(body.error?.code).toBe(-32601);
    expect(body.id).toBe(34);
  });

  it("a malformed body answers id null (id cannot be determined)", async () => {
    const res = await handleRpc("not-json{");
    const body = (await res.json()) as JsonRpcBody;
    expect(body.error?.code).toBe(-32700);
    expect(body.id).toBeNull();
  });

  it("a non-object body answers id null (id cannot be determined)", async () => {
    const res = await handleRpc("null");
    const body = (await res.json()) as JsonRpcBody;
    expect(body.error?.code).toBe(-32700);
    expect(body.id).toBeNull();
  });
});
