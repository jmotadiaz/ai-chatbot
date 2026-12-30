import { describe, expect, it } from "vitest";
import {
  isRpcMethod,
  RPC_METHOD_NAMES,
  type RpcMethod,
} from "../../../src/protocol";
import { summarizeRpcParams, summarizeRpcResult } from "../../../src/rpc-trace";
import { createTestWorkspace } from "../../helpers/workspace";
import { summarizeWorkerRpcParams } from "../../../src/client/worker-client";

// The table is bound to one boot-time workspace (ADR 0017); the wire contract
// it declares is unchanged.
const { methods: RPC_METHODS } = createTestWorkspace();

/**
 * The declarative RPC table (ticket 05, ADR 0016).
 *
 * Two properties matter and both used to be unenforceable:
 *
 * 1. every method the protocol declares has an entry with its four faces, and
 * 2. the client's trace projection is the worker's, not a copy of it — the copy
 *    had drifted and nobody noticed because no test compared the two.
 */
const PARAMS_FIXTURES: Record<RpcMethod, unknown> = {
  initializeSession: {
    userId: "u1",
    sessionId: "s1",
    project: "p",
    modelId: "m",
  },
  sendPrompt: {
    sessionId: "s1",
    prompt: "hello",
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "hi" }, { type: "image" }],
      },
    ],
    modelId: "m",
    thinkingLevel: "high",
  },
  getAvailableModels: {},
  getSessionMessages: { sessionId: "s1", project: "p" },
  getSessionSnapshot: { sessionId: "s1", project: "p", parentSessionId: "ps" },
  disposeSession: { sessionId: "s1", _traceRunId: "r1" },
  connectToSession: { sessionId: "s1", afterSeq: 3, epoch: "e1" },
  followUp: { sessionId: "s1", text: "secret instruction" },
  clearQueue: { sessionId: "s1" },
  steer: { sessionId: "s1", text: "secret instruction" },
  cancelRun: { sessionId: "s1" },
  getSubagentSession: { parentSessionId: "ps", toolCallId: "tc" },
  getSessionStatus: { sessionId: "s1" },
  getSessionModel: { sessionId: "s1", project: "p" },
  getSessionThinkingLevel: { sessionId: "s1", project: "p" },
  getSessionSkills: { sessionId: "s1" },
  getSessionPrompts: { sessionId: "s1" },
  resolvePrompt: { sessionId: "s1", promptName: "n", values: { a: "b" } },
  setCommentThreadResolved: {
    sessionId: "s1",
    project: "p",
    threadId: "t1",
    resolved: true,
  },
};

describe("RPC_METHODS", () => {
  it("declares exactly the methods the protocol publishes", () => {
    expect(Object.keys(RPC_METHODS).sort()).toEqual(
      [...RPC_METHOD_NAMES].sort(),
    );
  });

  it("gives every method its four faces", () => {
    for (const method of RPC_METHOD_NAMES) {
      const spec = RPC_METHODS[method];
      expect(typeof spec.validate, method).toBe("function");
      expect(typeof spec.handle, method).toBe("function");
      expect(typeof spec.summarizeParams, method).toBe("function");
      expect(typeof spec.summarizeResult, method).toBe("function");
    }
  });

  it("does not carry the framing failures as methods", () => {
    // `-32700` and `-32601` describe a request that named no method; they stay
    // in the dispatcher.
    expect(isRpcMethod("parseError")).toBe(false);
    expect(isRpcMethod("methodNotFound")).toBe(false);
    expect(isRpcMethod(undefined)).toBe(false);
  });
});

describe("client trace projection", () => {
  it("reports the worker's own params projection for every method", () => {
    for (const method of RPC_METHOD_NAMES) {
      const params = PARAMS_FIXTURES[method];
      expect(summarizeWorkerRpcParams(method, params), method).toEqual(
        RPC_METHODS[method].summarizeParams(params),
      );
      expect(summarizeWorkerRpcParams(method, params), method).toEqual(
        summarizeRpcParams(method, params),
      );
    }
  });

  it("covers the methods the old client copy had drifted away from", () => {
    // Three concrete regressions of the deleted copy: no `lastMessagePartCount`,
    // and `getSessionMessages`/`disposeSession` falling into the generic bucket.
    expect(summarizeWorkerRpcParams("sendPrompt", PARAMS_FIXTURES.sendPrompt))
      .toHaveProperty("lastMessagePartCount", 2);
    expect(
      summarizeWorkerRpcParams(
        "getSessionMessages",
        PARAMS_FIXTURES.getSessionMessages,
      ),
    ).toEqual({ sessionId: "s1", project: "p", hasParentSessionId: false });
    expect(
      summarizeWorkerRpcParams("disposeSession", PARAMS_FIXTURES.disposeSession),
    ).toEqual({ sessionId: "s1", hasTraceRunId: true });
  });

  it("never projects payloads, only sizes", () => {
    const summary = summarizeWorkerRpcParams(
      "followUp",
      PARAMS_FIXTURES.followUp,
    );
    expect(summary).toEqual({
      sessionId: "s1",
      textLength: 18,
      hasTraceRunId: false,
    });
    expect(JSON.stringify(summary)).not.toContain("secret");
  });

  it("summarizes setCommentThreadResolved params and result without dumping payloads", () => {
    expect(
      summarizeWorkerRpcParams(
        "setCommentThreadResolved",
        PARAMS_FIXTURES.setCommentThreadResolved,
      ),
    ).toEqual({
      sessionId: "s1",
      project: "p",
      threadId: "t1",
      resolved: true,
      hasTraceRunId: false,
    });
    expect(
      summarizeRpcResult("setCommentThreadResolved", {
        threadId: "t1",
        resolved: false,
      }),
    ).toEqual({ threadId: "t1", resolved: false });
  });

  it("keeps the generic projection for a method the seam does not know", () => {
    expect(summarizeRpcParams("doesNotExist", { sessionId: "s1", b: 1, a: 2 }))
      .toEqual({
        sessionId: "s1",
        keys: ["a", "b", "sessionId"],
        hasTraceRunId: false,
      });
    expect(summarizeRpcResult("doesNotExist", { anything: true })).toEqual({
      anything: true,
    });
  });

  it("summarizes getSessionSnapshot turnFiles with counts only and never leaks file paths", () => {
    const summary = summarizeRpcResult("getSessionSnapshot", {
      messages: [{ id: "m1" }, { id: "m2" }],
      running: false,
      cursor: { epoch: "e1", seq: 7 },
      pending: { steering: [], followUp: ["next"] },
      turnFiles: {
        "a-1": [
          { path: "secret/private.env", status: "modified" },
          { path: "src/index.ts", status: "added" },
        ],
        "a-2": [{ path: "README.md", status: "modified" }],
      },
    });
    expect(summary).toEqual({
      messageCount: 2,
      running: false,
      cursorSeq: 7,
      steeringCount: 0,
      followUpCount: 1,
      turnFileTurnCount: 2,
      turnFileCount: 3,
    });
    expect(JSON.stringify(summary)).not.toContain("secret");
    expect(JSON.stringify(summary)).not.toContain("private.env");
  });
});
