import { describe, it, expect, beforeEach } from "vitest";

const { handleRpc: dispatchRpc } = await import("../../../src/transports/http");
import { createTestWorkspace } from "../../helpers/workspace";

// One workspace per suite; the dispatcher is bound to its RPC table (ADR 0017).
const { workspace, methods } = createTestWorkspace();
const handleRpc = (body: string) => dispatchRpc(body, methods);

beforeEach(() => {
  workspace.getSessionRegistry().clear();
});

/**
 * JSON-RPC 2.0 id contract of `handleRpc`: every error response either echoes
 * the id of the request that caused it, or answers `id: null` when the id
 * cannot be determined (the body never parsed).
 *
 * These tests pin the id contract only; the status each code implies is pinned
 * where the framing is owned (ADR 0016): `400` for a client-side validation
 * error, `500` for an unknown method.
 */
type JsonRpcBody = {
  jsonrpc: string;
  id?: number | null;
  result?: unknown;
  error?: { code: number; message: string };
};

async function rpc(request: unknown, expectedStatus = 200) {
  const res = await handleRpc(JSON.stringify(request));
  expect(res.status).toBe(expectedStatus);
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
    }, 400);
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
    }, 400);
    expect(body.error?.code).toBe(-32602);
    expect(body.id).toBe(12);
  });

  it("an unknown method echoes the request id", async () => {
    const body = await rpc({
      jsonrpc: "2.0",
      method: "doesNotExist",
      params: {},
      id: 34,
    }, 500);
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
