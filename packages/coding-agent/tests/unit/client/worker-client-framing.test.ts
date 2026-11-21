import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  WorkerClient,
  WorkerRpcError,
  workerErrorDetails,
} from "../../../src/client/worker-client";

/**
 * Framing of the two stream RPCs: `sendPrompt` and `connectToSession`.
 *
 * A pre-stream rejection from the worker (busy Message Edit, missing session,
 * blocked model) arrives as a JSON-RPC `error` — with a real HTTP status since
 * ADR 0016, and as `200 application/json` from an older worker during the
 * rollout window. Returning that body as the "stream" is what made a rejected
 * turn neither start nor fail, so the client must turn it into a
 * `WorkerRpcError` with the code preserved and let the BFF route map it to an
 * HTTP status.
 *
 * The success cases are pinned here too: the guard may only fire for
 * `application/json`, never for the ndjson stream a healthy turn returns.
 */
const RPC_URL = "http://worker.test/rpc";
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function jsonRpcError(code: number, message: string) {
  return HttpResponse.json({ jsonrpc: "2.0", id: 1, error: { code, message } });
}

async function rejected(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected the promise to reject");
    },
    (err: unknown) => err,
  );
}

describe("WorkerClient stream framing", () => {
  it("throws WorkerRpcError with the code for a 200 + JSON-RPC error on sendPrompt", async () => {
    server.use(
      http.post(RPC_URL, () =>
        jsonRpcError(
          -32603,
          "Cannot edit a message while the agent is running",
        ),
      ),
    );
    const client = new WorkerClient("http://worker.test");

    const err = await rejected(
      client.sendPrompt({ sessionId: "s1", prompt: "edited message" }),
    );

    expect(err).toBeInstanceOf(WorkerRpcError);
    expect((err as WorkerRpcError).code).toBe(-32603);
    // The BFF strips the transport prefix and shows this verbatim.
    expect(workerErrorDetails(err)).toEqual({
      code: -32603,
      message: "Cannot edit a message while the agent is running",
    });
  });

  it("preserves a non-JSON-RPC code (409) on connectToSession", async () => {
    server.use(
      http.post(RPC_URL, () =>
        jsonRpcError(409, "A message is already pending"),
      ),
    );
    const client = new WorkerClient("http://worker.test");

    const err = await rejected(
      client.connectToSession({ sessionId: "s1", afterSeq: 7, epoch: "e1" }),
    );

    expect(err).toBeInstanceOf(WorkerRpcError);
    expect(workerErrorDetails(err)).toEqual({
      code: 409,
      message: "A message is already pending",
    });
  });

  it("fails explicitly with a body fragment when the JSON does not parse", async () => {
    server.use(
      http.post(
        RPC_URL,
        () =>
          new HttpResponse("<html>gateway timeout</html>", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const client = new WorkerClient("http://worker.test");

    const err = await rejected(
      client.sendPrompt({ sessionId: "s1", prompt: "hello" }),
    );

    expect(err).not.toBeInstanceOf(WorkerRpcError);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("sendPrompt");
    expect((err as Error).message).toContain("<html>gateway timeout</html>");
  });

  it("still returns the ndjson stream of a successful sendPrompt", async () => {
    const line = JSON.stringify({ seq: 1, event: { type: "RUN_FINISHED" } });
    server.use(
      http.post(
        RPC_URL,
        () =>
          new HttpResponse(`${line}\n`, {
            status: 200,
            headers: { "Content-Type": "application/x-ndjson" },
          }),
      ),
    );
    const client = new WorkerClient("http://worker.test");

    const stream = await client.sendPrompt({ sessionId: "s1", prompt: "hello" });

    expect(await new Response(stream).text()).toBe(`${line}\n`);
  });
});
