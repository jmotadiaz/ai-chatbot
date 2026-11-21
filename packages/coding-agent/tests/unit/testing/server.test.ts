import { describe, expect, it } from "vitest";
import {
  NDJSON_CONTENT_TYPE,
  framesText,
  loggedFrames,
  rpcErrorReply,
  rpcResult,
  rpcStream,
} from "../../../src/testing/fixtures";
import { createWorkerScenario } from "../../../src/testing/scenario";
import { startWorkerScenarioServer } from "../../../src/testing/server";
import { RpcErrorCode } from "../../../src/protocol";

/**
 * The standalone scenario server: the same dispatcher the MSW adapter renders,
 * answered over a real socket. What is pinned here is that a scenario's
 * transport-neutral result becomes exactly the bytes the worker writes — the
 * status of an error, the JSON-RPC envelope, the ndjson framing and the pacing
 * of a stream — so the Playwright suite can trust it as the Test Environment's
 * worker (ADR 0016 §4).
 */

async function post(
  baseUrl: string,
  body: string,
  path = "/rpc",
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

function rpcBody(method: string, params: unknown = {}, id = 7): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}

describe("startWorkerScenarioServer", () => {
  it("answers a result over a real socket with the request id echoed", async () => {
    const scenario = createWorkerScenario({
      responders: { initializeSession: (params) => rpcResult({ echoed: params }) },
    });
    const server = await startWorkerScenarioServer(scenario.handle);
    try {
      const response = await post(
        server.url,
        rpcBody("initializeSession", { sessionId: "s1" }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: { echoed: { sessionId: "s1" } },
      });
      expect(scenario.calls).toEqual([
        { method: "initializeSession", params: { sessionId: "s1" }, id: 7 },
      ]);
    } finally {
      await server.close();
    }
  });

  it("answers a scenario error with the status its code implies", async () => {
    const scenario = createWorkerScenario({
      responders: {
        followUp: () => rpcErrorReply(RpcErrorCode.QUEUE_CONFLICT, "busy"),
      },
    });
    const server = await startWorkerScenarioServer(scenario.handle);
    try {
      const response = await post(server.url, rpcBody("followUp", { text: "x" }));

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: 7,
        error: { code: RpcErrorCode.QUEUE_CONFLICT, message: "busy" },
      });
    } finally {
      await server.close();
    }
  });

  it("frames a stream as ndjson of logged events, in order", async () => {
    const frames = loggedFrames([
      { type: "RUN_STARTED", threadId: "s1", runId: "r1" },
      { type: "RUN_FINISHED", threadId: "s1", runId: "r1" },
    ]);
    const scenario = createWorkerScenario({
      responders: { sendPrompt: () => rpcStream(frames) },
    });
    const server = await startWorkerScenarioServer(scenario.handle);
    try {
      const response = await post(server.url, rpcBody("sendPrompt", { prompt: "hi" }));

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(NDJSON_CONTENT_TYPE);
      expect(await response.text()).toBe(framesText(frames));
    } finally {
      await server.close();
    }
  });

  it("delivers a paced stream frame by frame and reports a cancelled read", async () => {
    let cancelled = 0;
    const [first, ...rest] = loggedFrames([
      { type: "RUN_STARTED", threadId: "s1", runId: "r1" },
      { type: "TEXT_MESSAGE_CHUNK", messageId: "m1", role: "assistant", delta: "never" },
    ]);
    const frames = [first!, { ...rest[0]!, delayMs: 5_000 }];
    const scenario = createWorkerScenario({
      responders: {
        sendPrompt: () => rpcStream(frames, { onCancel: () => (cancelled += 1) }),
      },
    });
    const server = await startWorkerScenarioServer(scenario.handle);
    const controller = new AbortController();
    try {
      const response = await fetch(`${server.url}/rpc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rpcBody("sendPrompt", { prompt: "hi" }),
        signal: controller.signal,
      });

      const reader = response.body!.getReader();
      // The first frame arrives without waiting for the second one's pacing.
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toBe(frames[0]!.text);

      controller.abort();
      await reader.cancel().catch(() => {});

      // The disconnect reaches the scenario: the consumer closed a stream
      // nobody read to the end.
      await expect.poll(() => cancelled, { timeout: 5_000 }).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("answers the worker's only route and nothing else", async () => {
    const scenario = createWorkerScenario();
    const server = await startWorkerScenarioServer(scenario.handle);
    try {
      const notRpc = await post(server.url, rpcBody("initializeSession"), "/nope");
      expect(notRpc.status).toBe(404);

      const notJson = await post(server.url, "not json");
      expect(notJson.status).toBe(400);
      expect(await notJson.json()).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: RpcErrorCode.PARSE_ERROR,
          message: "Parse error: body is not valid JSON",
        },
      });
      // Neither attempt reached a responder, and neither was recorded.
      expect(scenario.calls).toEqual([]);
      expect(scenario.requests).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("closes a stream still being paced when the server shuts down", async () => {
    const [first, ...rest] = loggedFrames([
      { type: "RUN_STARTED", threadId: "s1", runId: "r1" },
      { type: "RUN_FINISHED", threadId: "s1", runId: "r1" },
    ]);
    const frames = [first!, { ...rest[0]!, delayMs: 60_000 }];
    const scenario = createWorkerScenario({
      responders: { sendPrompt: () => rpcStream(frames) },
    });
    const server = await startWorkerScenarioServer(scenario.handle);

    const response = await fetch(`${server.url}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: rpcBody("sendPrompt", { prompt: "hi" }),
    });
    const reader = response.body!.getReader();
    await reader.read();

    // close() must not wait for the 60 s pacing to elapse: the socket is torn
    // down, so the consumer's read settles as done instead of hanging.
    await server.close();
    await expect
      .poll(() => reader.read().then((chunk) => chunk.done, () => true))
      .toBe(true);
  });

  it("binds an ephemeral port when none is requested", async () => {
    const scenario = createWorkerScenario();
    const server = await startWorkerScenarioServer(scenario.handle);
    try {
      expect(server.port).toBeGreaterThan(0);
      expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    } finally {
      await server.close();
    }
  });
});
