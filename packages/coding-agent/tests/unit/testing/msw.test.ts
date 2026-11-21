import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { RpcErrorCode } from "../../../src/protocol";
import { createWorkerHandlers } from "../../../src/testing/msw";
import {
  createWorkerScenario,
  createWorkerScenarioFromFixture,
  WORKER_SCENARIOS,
} from "../../../src/testing/scenario";
import {
  createCancelTracker,
  loggedFrames,
  rpcStream,
} from "../../../src/testing/fixtures";
import type { WorkerScenarioRequest } from "../../../src/testing/types";

/**
 * The MSW adapter is the only module of the toolkit that knows MSW; what is
 * pinned here is that it answers the dispatcher's bytes — the same ones the
 * future standalone server writes — instead of inventing its own framing.
 */
const server = setupServer();

beforeAll(() => {
  // msw/node clones every mocked response for its event emitter, and cloning
  // tees the body: the consumer's `stream.cancel()` would then wait forever for
  // a branch nobody consumes. Cancelling the clone's branch releases the tee so
  // a consumer that closes a stream without reading it (a detached turn) is
  // observable here. Consumers of the toolkit need the same one-liner.
  server.events.on("response:mocked", ({ response }) => {
    void response.body?.cancel().catch(() => {});
  });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const RPC_URL = "http://worker.test/rpc";

function install(scenario: ReturnType<typeof createWorkerScenario>): void {
  server.use(...createWorkerHandlers(scenario.handle));
}

async function post(body: unknown): Promise<Response> {
  return fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("createWorkerHandlers", () => {
  it("answers a result as the dispatcher renders it", async () => {
    const scenario = createWorkerScenario();
    install(scenario);

    const res = await post({ jsonrpc: "2.0", method: "initializeSession", params: {}, id: 11 });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({
      jsonrpc: "2.0",
      id: 11,
      result: { sessionId: "fixture-session" },
    });
  });

  it("answers a pre-stream failure with its real status, not a 200", async () => {
    const scenario = createWorkerScenarioFromFixture(WORKER_SCENARIOS["queue-conflict"]);
    install(scenario);

    const res = await post({
      jsonrpc: "2.0",
      method: "followUp",
      params: { sessionId: "s1", text: "again" },
      id: 3,
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: number } };
    expect(body.error.code).toBe(RpcErrorCode.QUEUE_CONFLICT);
    expect(scenario.calls).toHaveLength(1);
  });

  it("answers an unknown method with a 500 JSON-RPC error", async () => {
    install(createWorkerScenario());

    const res = await post({ jsonrpc: "2.0", method: "nope", params: {}, id: 4 });

    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: { code: RpcErrorCode.METHOD_NOT_FOUND } });
  });

  it("streams an ndjson body the consumer can read line by line", async () => {
    install(createWorkerScenario());

    const res = await post({ jsonrpc: "2.0", method: "sendPrompt", params: {}, id: 5 });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const lines = (await res.text()).split("\n").filter(Boolean);
    expect(lines.length).toBeGreaterThan(1);
    expect(JSON.parse(lines[0]!).event.type).toBe("RUN_STARTED");
  });

  it("delivers a paced stream frame by frame, not buffered", async () => {
    const frames = loggedFrames(
      [{ type: "RUN_STARTED" }, { type: "RUN_FINISHED" }],
      { delayMs: 5 },
    );
    install(
      createWorkerScenario({
        responders: { sendPrompt: () => ({ kind: "stream", frames }) },
      }),
    );

    const res = await post({ jsonrpc: "2.0", method: "sendPrompt", params: {}, id: 6 });
    const reader = res.body!.getReader();
    const received: string[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received.push(new TextDecoder().decode(value));
    }

    expect(received).toEqual(frames.map((frame) => frame.text));
  });

  it("leaves a cancelled paced stream with no pending timers", async () => {
    const frames = loggedFrames(
      [{ type: "RUN_STARTED" }, { type: "RUN_FINISHED" }],
      { delayMs: 60_000 },
    );
    install(
      createWorkerScenario({
        responders: { sendPrompt: () => ({ kind: "stream", frames }) },
      }),
    );

    const res = await post({ jsonrpc: "2.0", method: "sendPrompt", params: {}, id: 7 });
    const reader = res.body!.getReader();
    // The first frame is 60 s away: cancelling must not leave the wait pending.
    await reader.cancel();

    expect(res.status).toBe(200);
  });

  it("reports a consumer closing the stream through the scenario's cancel tracker", async () => {
    const tracker = createCancelTracker();
    // Paced, so the reply is still open when the consumer walks away: a
    // detached turn cancels at once instead of waiting for the whole run.
    install(
      createWorkerScenario({
        responders: {
          sendPrompt: () =>
            rpcStream(loggedFrames([{ type: "RUN_STARTED" }], { delayMs: 60_000 }), {
              onCancel: tracker.onCancel,
            }),
        },
      }),
    );

    const res = await post({ jsonrpc: "2.0", method: "sendPrompt", params: {}, id: 9 });
    await res.body!.cancel();

    expect(tracker.cancelled).toBe(true);
    await tracker.whenCancelled;
  });

  it("does not capture requests outside its own route", async () => {
    install(createWorkerScenario());

    // `onUnhandledRequest: "error"` throws for the gateway call, proving the
    // worker handlers are scoped to POST */rpc.
    await expect(fetch("http://gateway.test/v1/models/catalog")).rejects.toThrow();
  });

  it("records the transport-level request the consumer audits", async () => {
    const scenario = createWorkerScenario();
    install(scenario);

    await post({ jsonrpc: "2.0", method: "getSessionStatus", params: { sessionId: "s7" }, id: 8 });

    const request: WorkerScenarioRequest = scenario.requests[0]!;
    expect(request).toMatchObject({ method: "POST", path: "/rpc" });
    expect(request.headers["content-type"]).toBe("application/json");
    expect(scenario.calls).toEqual([
      { method: "getSessionStatus", params: { sessionId: "s7" }, id: 8 },
    ]);
  });
});
