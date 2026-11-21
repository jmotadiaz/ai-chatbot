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

const { handleRpc, summarizeRpcParams } = await import("../../../src/transports/http");
import { sessionRegistry } from "../../../src/session/session-registry";
import { SessionEventLog } from "../../../src/agui/event-log";

beforeEach(() => {
  sessionRegistry.clear();
});

async function rpcCall(params: unknown) {
  const res = await handleRpc(
    JSON.stringify({ jsonrpc: "2.0", method: "connectToSession", params, id: 1 }),
  );
  return {
    status: res.status,
    body: (await res.json()) as { error?: { code: number; message: string } },
  };
}

function seedConnectedSession(sessionId: string) {
  sessionRegistry.set(sessionId, {
    sessionId,
    project: "p",
    runtime: { session: {} } as never,
    eventLog: new SessionEventLog(),
  } as never);
}

describe("connectToSession RPC param validation", () => {
  it("rejects a connect request with no cursor", async () => {
    const { status, body } = await rpcCall({ sessionId: "s1" });
    expect(status).toBe(400);
    expect(body.error).toEqual({
      code: -32602,
      message: "afterSeq and epoch are required",
    });
  });

  it("rejects a connect request missing epoch", async () => {
    const { status, body } = await rpcCall({ sessionId: "s1", afterSeq: 0 });
    expect(status).toBe(400);
    expect(body.error).toEqual({
      code: -32602,
      message: "afterSeq and epoch are required",
    });
  });

  it("rejects a connect request missing afterSeq", async () => {
    const { status, body } = await rpcCall({ sessionId: "s1", epoch: "epoch-1" });
    expect(status).toBe(400);
    expect(body.error).toEqual({
      code: -32602,
      message: "afterSeq and epoch are required",
    });
  });
});

describe("connectToSession pre-stream framing (ADR 0016)", () => {
  it("answers a stale cursor epoch with a typed 409 before the stream exists", async () => {
    seedConnectedSession("s-epoch");

    const { status, body } = await rpcCall({
      sessionId: "s-epoch",
      epoch: "stale-epoch",
      afterSeq: 0,
    });

    // The epoch check used to run inside the stream's start(), so it errored
    // the stream after a 200 and the transport destroyed the socket; now it
    // fails before the Response exists and the client can reset its cursor.
    expect(status).toBe(409);
    expect(body.error).toEqual({ code: 409, message: "Cursor epoch mismatch" });
  });

  it("still closes an empty stream for an unknown session (preserved behaviour)", async () => {
    const res = await handleRpc(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "connectToSession",
        params: { sessionId: "nope", epoch: "e", afterSeq: 0 },
        id: 1,
      }),
    );

    // Deliberately not a 404: the Chatbot's reconnect tolerates an
    // unmaterialised session and synthesizes its own run envelope. Typing this
    // path is a separate decision, recorded in the ADR as preserved behaviour.
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });
});

describe("summarizeRpcParams", () => {
  it("never includes attachment payloads for sendPrompt, only counts", () => {
    const summary = summarizeRpcParams("sendPrompt", {
      sessionId: "s1",
      prompt: "hi",
      messages: [
        {
          id: "u1",
          role: "user",
          content: [
            { type: "text", text: "hi" },
            {
              type: "image",
              source: { type: "data", value: "a".repeat(5000), mimeType: "image/png" },
            },
            {
              type: "document",
              source: { type: "data", value: "b".repeat(5000), mimeType: "text/plain" },
              metadata: { filename: "notes.txt" },
            },
          ],
        },
      ],
    });

    expect(summary).toEqual({
      sessionId: "s1",
      promptLength: 2,
      messageCount: 1,
      lastMessagePartCount: 3,
      imageCount: 1,
      documentCount: 1,
      hasTraceRunId: false,
    });
    expect(JSON.stringify(summary)).not.toContain("aaaa");
    expect(JSON.stringify(summary)).not.toContain("bbbb");
  });
});
