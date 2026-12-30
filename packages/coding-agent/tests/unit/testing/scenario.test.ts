import { describe, expect, it } from "vitest";
import { RpcErrorCode } from "../../../src/protocol";
import {
  WORKER_SCENARIOS,
  WORKER_SCENARIO_NAMES,
  createWorkerScenario,
  createWorkerScenarioFromFixture,
  defaultWorkerResponders,
  workerScenarioFixture,
} from "../../../src/testing/scenario";
import type { WorkerScenarioRequest } from "../../../src/testing/types";

function rpcRequest(method: string, params: unknown = {}, id = 1): WorkerScenarioRequest {
  return {
    method: "POST",
    path: "/rpc",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id }),
  };
}

describe("createWorkerScenario", () => {
  it("answers the healthy worker surface for every declared method", async () => {
    const scenario = createWorkerScenario();

    for (const method of Object.keys(defaultWorkerResponders())) {
      const result = await scenario.handle(rpcRequest(method, { sessionId: "s1" }));

      expect(result.kind, method).toBe(
        method === "sendPrompt" || method === "connectToSession" ? "stream" : "json",
      );
      expect(result.status, method).toBe(200);
      if (result.kind === "json") expect(result.body.error, method).toBeUndefined();
    }
  });

  it("echoes the request id and records method and params", async () => {
    const scenario = createWorkerScenario();

    const result = await scenario.handle(
      rpcRequest("initializeSession", { sessionId: "s9", project: "p" }, 34),
    );

    expect(result.body).toEqual({ jsonrpc: "2.0", id: 34, result: { sessionId: "s9" } });
    expect(scenario.calls).toEqual([
      { method: "initializeSession", params: { sessionId: "s9", project: "p" }, id: 34 },
    ]);
    expect(scenario.requests).toHaveLength(1);
    expect(scenario.requests[0]!.headers["content-type"]).toBe("application/json");
    expect(scenario.requests[0]!.body).toContain("initializeSession");
  });

  it("answers an unknown method with -32601 and a 500, like the real worker", async () => {
    const scenario = createWorkerScenario();

    const result = await scenario.handle(rpcRequest("doesNotExist", {}, 12));

    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      jsonrpc: "2.0",
      id: 12,
      error: { code: RpcErrorCode.METHOD_NOT_FOUND, message: "Method not found: doesNotExist" },
    });
  });

  it("answers a malformed body with -32700, id null and a 400", async () => {
    const scenario = createWorkerScenario();

    const result = await scenario.handle({
      method: "POST",
      path: "/rpc",
      headers: {},
      body: "not-json{",
    });

    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: RpcErrorCode.PARSE_ERROR },
    });
    expect(scenario.requests).toHaveLength(0);
  });

  it("answers any route but POST /rpc with a plain-text 404", async () => {
    const scenario = createWorkerScenario();

    const wrongPath = await scenario.handle({
      method: "POST",
      path: "/artifacts",
      headers: {},
      body: "{}",
    });
    const wrongMethod = await scenario.handle({
      method: "GET",
      path: "/rpc",
      headers: {},
      body: "",
    });

    expect(wrongPath).toEqual({
      kind: "text",
      status: 404,
      headers: { "Content-Type": "application/json" },
      body: "Not found",
    });
    expect(wrongMethod.status).toBe(404);
    expect(scenario.requests).toHaveLength(0);
  });

  it("merges responder overrides over the healthy defaults without leaking state", async () => {
    const first = createWorkerScenario({
      responders: {
        getSessionPrompts: () => ({ kind: "result", result: { prompts: [] } }),
      },
    });
    const second = createWorkerScenario();

    await first.handle(rpcRequest("getSessionPrompts", { sessionId: "s1" }));
    const other = await second.handle(rpcRequest("getSessionPrompts", { sessionId: "s1" }));
    const untouched = await first.handle(rpcRequest("getSessionSkills", { sessionId: "s1" }));

    expect((first.requests[0]!.rpc!.params as { sessionId: string }).sessionId).toBe("s1");
    expect((other.body as { result: { prompts: unknown[] } }).result.prompts.length).toBeGreaterThan(0);
    expect(untouched.body).toMatchObject({ result: { skills: expect.any(Array) } });
    expect(first.calls).toHaveLength(2);
    expect(second.calls).toHaveLength(1);

    first.reset();
    expect(first.calls).toHaveLength(0);
    expect(first.requests).toHaveLength(0);
    expect(second.calls).toHaveLength(1);
  });

  it("answers a throwing responder with the internal error instead of a rejected request", async () => {
    const scenario = createWorkerScenario({
      responders: {
        getSessionModel: () => {
          throw new Error("scenario bug");
        },
      },
    });

    const result = await scenario.handle(rpcRequest("getSessionModel", { sessionId: "s1" }, 5));

    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      jsonrpc: "2.0",
      id: 5,
      error: { code: RpcErrorCode.INTERNAL_ERROR, message: "scenario bug" },
    });
  });
});

describe("WORKER_SCENARIOS", () => {
  it("declares every scenario with a request and an answer", () => {
    expect(WORKER_SCENARIO_NAMES.length).toBeGreaterThanOrEqual(5);

    for (const name of WORKER_SCENARIO_NAMES) {
      const fixture = workerScenarioFixture(name);
      expect(fixture.name).toBe(name);
      expect(fixture.description.length).toBeGreaterThan(0);
      expect(fixture.request.method.length).toBeGreaterThan(0);
      expect(["result", "error", "stream"]).toContain(fixture.answer.kind);
    }
  });

  it("covers the framing failures of ADR 0016", () => {
    expect(Object.keys(WORKER_SCENARIOS).sort()).toEqual([
      "comment-thread-resolve-conflict",
      "comment-thread-resolved",
      "epoch-mismatch",
      "happy-run-with-tools",
      "message-edit-rejected",
      "queue-conflict",
      "session-not-found",
    ]);
  });

  it("renders an error scenario with a real status, never a 200", () => {
    const scenario = createWorkerScenarioFromFixture(WORKER_SCENARIOS["epoch-mismatch"]);

    return scenario.handle(rpcRequest("connectToSession", { sessionId: "s1" })).then((result) => {
      expect(result.status).toBe(409);
      expect(result.body).toMatchObject({
        error: { code: RpcErrorCode.CURSOR_EPOCH_MISMATCH, message: "Cursor epoch mismatch" },
      });
    });
  });

  it("keeps the params the consumer sent while answering the fixture's reply", async () => {
    const scenario = createWorkerScenarioFromFixture(WORKER_SCENARIOS["session-not-found"]);

    const result = await scenario.handle(
      rpcRequest("sendPrompt", { sessionId: "some-other-session", prompt: "hi" }, 3),
    );

    expect(result.status).toBe(404);
    expect(scenario.calls).toEqual([
      { method: "sendPrompt", params: { sessionId: "some-other-session", prompt: "hi" }, id: 3 },
    ]);
  });
});
