import { describe, expect, it } from "vitest";
import {
  ConflictError,
  CursorEpochMismatchError,
  InvalidParamsError,
  RpcErrorCode,
  SessionNotFoundError,
  emptyPendingQueues,
  isRpcErrorCode,
  pendingQueuesOf,
  readRpcErrorBody,
  rpcErrorCodeOf,
  rpcErrorDetails,
  rpcErrorHttpStatus,
  stringArrayOf,
} from "../../src/protocol";
import { QueueConflictError } from "../../src/session/pending-queues";

describe("the code→status table (ADR 0016)", () => {
  it("answers every defined code with the status the caller must act on", () => {
    expect(rpcErrorHttpStatus(RpcErrorCode.PARSE_ERROR)).toBe(400);
    expect(rpcErrorHttpStatus(RpcErrorCode.INVALID_PARAMS)).toBe(400);
    expect(rpcErrorHttpStatus(RpcErrorCode.SESSION_NOT_FOUND)).toBe(404);
    // Both 409 conditions share the wire value: same client action.
    expect(rpcErrorHttpStatus(RpcErrorCode.QUEUE_CONFLICT)).toBe(409);
    expect(rpcErrorHttpStatus(RpcErrorCode.CURSOR_EPOCH_MISMATCH)).toBe(409);
    // An unknown method is a protocol mismatch, not a missing resource.
    expect(rpcErrorHttpStatus(RpcErrorCode.METHOD_NOT_FOUND)).toBe(500);
    expect(rpcErrorHttpStatus(RpcErrorCode.INTERNAL_ERROR)).toBe(500);
  });

  it("falls back to 500 for a code it does not know", () => {
    expect(rpcErrorHttpStatus(-32000)).toBe(500);
    expect(rpcErrorHttpStatus(418)).toBe(500);
  });
});

describe("typed errors", () => {
  it("carries the code and the message verbatim", () => {
    expect(rpcErrorDetails(new SessionNotFoundError())).toEqual({
      code: RpcErrorCode.SESSION_NOT_FOUND,
      message: "Session not found",
    });
    expect(
      rpcErrorDetails(new ConflictError("Cannot steer while no turn is running")),
    ).toEqual({
      code: RpcErrorCode.QUEUE_CONFLICT,
      message: "Cannot steer while no turn is running",
    });
    expect(rpcErrorDetails(new InvalidParamsError("text is required"))).toEqual({
      code: RpcErrorCode.INVALID_PARAMS,
      message: "text is required",
    });
    expect(rpcErrorDetails(new CursorEpochMismatchError())).toEqual({
      code: RpcErrorCode.CURSOR_EPOCH_MISMATCH,
      message: "Cursor epoch mismatch",
    });
    // The pre-existing queue conflict keeps its wire code.
    expect(new QueueConflictError("already pending").code).toBe(409);
  });

  it("classifies a foreign error only by a code this seam defines", () => {
    expect(rpcErrorCodeOf(Object.assign(new Error("boom"), { code: 409 }))).toBe(409);
    // A driver's private code never reaches the wire.
    expect(rpcErrorCodeOf(Object.assign(new Error("boom"), { code: 23505 }))).toBe(
      RpcErrorCode.INTERNAL_ERROR,
    );
    expect(rpcErrorCodeOf(new Error("boom"))).toBe(RpcErrorCode.INTERNAL_ERROR);
    expect(rpcErrorCodeOf("not an error")).toBe(RpcErrorCode.INTERNAL_ERROR);
  });

  it("knows exactly the codes it defines", () => {
    expect(isRpcErrorCode(409)).toBe(true);
    expect(isRpcErrorCode(404)).toBe(true);
    expect(isRpcErrorCode(-32602)).toBe(true);
    expect(isRpcErrorCode(-32000)).toBe(false);
  });
});

describe("payload coercers", () => {
  it("drops non-string entries and never aliases the input", () => {
    expect(stringArrayOf(["a", 1, null, "b"])).toEqual(["a", "b"]);
    expect(stringArrayOf(undefined)).toEqual([]);
    expect(stringArrayOf("a")).toEqual([]);

    const raw = { steering: ["s"], followUp: ["f", 2] };
    const queues = pendingQueuesOf(raw);
    expect(queues).toEqual({ steering: ["s"], followUp: ["f"] });
    expect(queues.steering).not.toBe(raw.steering);
  });

  it("reads anything malformed as empty queues", () => {
    expect(pendingQueuesOf(undefined)).toEqual(emptyPendingQueues());
    expect(pendingQueuesOf(null)).toEqual({ steering: [], followUp: [] });
    expect(pendingQueuesOf({ steering: "nope" })).toEqual({
      steering: [],
      followUp: [],
    });
  });
});

describe("readRpcErrorBody", () => {
  const json = (body: unknown, status = 409) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("reads the worker's code and message off a non-2xx body", async () => {
    const error = await readRpcErrorBody(
      json({ jsonrpc: "2.0", id: 1, error: { code: 409, message: "already pending" } }),
    );
    expect(error).toEqual({ code: 409, message: "already pending" });
  });

  it("returns null for a success body, a non-JSON body or an unparseable body", async () => {
    expect(await readRpcErrorBody(json({ jsonrpc: "2.0", id: 1, result: {} }, 200))).toBeNull();
    expect(await readRpcErrorBody(new Response("Cursor reset required", { status: 409 }))).toBeNull();
    expect(
      await readRpcErrorBody(
        new Response("{ not json", {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      ),
    ).toBeNull();
  });

  it("rejects a malformed error member", async () => {
    expect(
      await readRpcErrorBody(json({ jsonrpc: "2.0", id: 1, error: { code: "409" } })),
    ).toBeNull();
  });
});
