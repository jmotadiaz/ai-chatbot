import { describe, expect, it } from "vitest";
import { RpcErrorCode, rpcErrorHttpStatus } from "../../../src/protocol";
import {
  FIXTURE_EPOCH,
  JSON_CONTENT_TYPE,
  NDJSON_CONTENT_TYPE,
  expectedHttpStatus,
  framesText,
  happyRunWithToolsFrames,
  loggedFrames,
  renderReply,
  rpcErrorReply,
  rpcResult,
  rpcStream,
} from "../../../src/testing/fixtures";

/**
 * Rendering is the shared half of every transport: the MSW adapter and (ticket
 * 07) the standalone scenario server both consume `renderReply`, so what is
 * pinned here is the wire contract itself — status per code, the JSON-RPC
 * envelope and the ndjson framing.
 */
describe("renderReply", () => {
  it("answers a result as 200 application/json with the request id echoed", () => {
    const result = renderReply(42, rpcResult({ sessionId: "s1" }));

    expect(result).toEqual({
      kind: "json",
      status: 200,
      headers: { "Content-Type": JSON_CONTENT_TYPE },
      body: { jsonrpc: "2.0", id: 42, result: { sessionId: "s1" } },
    });
  });

  it("derives the status of every error from the seam's code→status table", () => {
    const cases: Array<[number, number]> = [
      [RpcErrorCode.PARSE_ERROR, 400],
      [RpcErrorCode.INVALID_PARAMS, 400],
      [RpcErrorCode.SESSION_NOT_FOUND, 404],
      [RpcErrorCode.QUEUE_CONFLICT, 409],
      [RpcErrorCode.CURSOR_EPOCH_MISMATCH, 409],
      [RpcErrorCode.METHOD_NOT_FOUND, 500],
      [RpcErrorCode.INTERNAL_ERROR, 500],
    ];

    for (const [code, status] of cases) {
      const reply = rpcErrorReply(code, "boom");
      const result = renderReply(7, reply);

      expect(expectedHttpStatus(reply)).toBe(status);
      expect(result.status).toBe(status);
      expect(result.status).toBe(rpcErrorHttpStatus(code));
      expect(result.body).toEqual({
        jsonrpc: "2.0",
        id: 7,
        error: { code, message: "boom" },
      });
    }
  });

  it("never answers an error as a 200", () => {
    const result = renderReply(1, rpcErrorReply(RpcErrorCode.QUEUE_CONFLICT, "busy"));

    expect(result.kind).toBe("json");
    expect(result.status).not.toBe(200);
  });

  it("keeps the JSON-RPC id of every response, successful or not", () => {
    for (const reply of [rpcResult(null), rpcErrorReply(RpcErrorCode.SESSION_NOT_FOUND, "gone")]) {
      const result = renderReply(9, reply);
      expect(result.body.jsonrpc).toBe("2.0");
      expect(result.body.id).toBe(9);
    }
  });

  it("answers id null when the request id could not be determined", () => {
    const result = renderReply(null, rpcErrorReply(RpcErrorCode.PARSE_ERROR, "Parse error"));

    expect(result.body.id).toBeNull();
    expect(result.status).toBe(400);
  });

  it("answers a stream as 200 application/x-ndjson with one logged event per line", () => {
    const frames = happyRunWithToolsFrames({ threadId: "s1", runId: "r1" });
    const result = renderReply(1, rpcStream(frames));

    expect(result.kind).toBe("stream");
    expect(result.status).toBe(200);
    expect(result.headers["Content-Type"]).toBe(NDJSON_CONTENT_TYPE);

    const lines = framesText(result.kind === "stream" ? result.frames : [])
      .split("\n")
      .filter(Boolean);
    expect(lines.length).toBe(frames.length);
    for (const [index, line] of lines.entries()) {
      expect(JSON.parse(line)).toEqual({
        epoch: FIXTURE_EPOCH,
        seq: index + 1,
        event: expect.objectContaining({ type: expect.any(String) }),
      });
    }
  });
});

describe("loggedFrames", () => {
  it("stamps an increasing seq starting at the requested one", () => {
    const frames = loggedFrames(
      [{ type: "RUN_STARTED" }, { type: "RUN_FINISHED" }],
      { startSeq: 7, epoch: "e1" },
    );

    expect(frames.map((frame) => JSON.parse(frame.text))).toEqual([
      { epoch: "e1", seq: 7, event: { type: "RUN_STARTED" } },
      { epoch: "e1", seq: 8, event: { type: "RUN_FINISHED" } },
    ]);
  });

  it("carries the optional pacing per frame", () => {
    const [paced] = loggedFrames([{ type: "RUN_STARTED" }], { delayMs: 12 });
    const [unpaced] = loggedFrames([{ type: "RUN_STARTED" }]);

    expect(paced!.delayMs).toBe(12);
    expect(unpaced!.delayMs).toBeUndefined();
  });
});
