import { describe, it, expect, afterEach, vi } from "vitest";
import { buildSubagentToolDescription } from "../../../src/extensions/subagent/description";
import registerSubagentExtension from "../../../src/extensions/subagent/index";
import type { SubagentRunner } from "../../../src/subagent/subagent-types";

const LEGACY_BRIDGE_KEY = Symbol.for("codingAgent.subagentRunner");

type ToolExecute = (
  toolCallId: string,
  params: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onUpdate: undefined,
  ctx: { sessionManager: { getSessionId: () => string } },
) => Promise<{
  content: Array<{ type: string; text: string }>;
  details: Record<string, unknown>;
  isError?: boolean;
}>;

interface RegisteredTool {
  name: string;
  description: string;
  execute: ToolExecute;
}

const successfulRunner: SubagentRunner = async (_parentSessionId, toolCallId) => ({
  content: [{ type: "text", text: "done" }],
  details: {
    subSessionId: "sub-1",
    parentSessionId: "parent-1",
    parentToolCallId: toolCallId,
  },
});

/** Register through the in-process seam: dependencies are injected, not global. */
function load(options: { runner?: SubagentRunner; models?: string[] } = {}) {
  const tools: RegisteredTool[] = [];
  registerSubagentExtension(
    { registerTool: (tool: RegisteredTool) => tools.push(tool) } as never,
    { runner: options.runner ?? successfulRunner, models: options.models ?? [] },
  );
  return tools;
}

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[LEGACY_BRIDGE_KEY];
});

describe("subagent extension", () => {
  it("description lists available models and reserved agent param", () => {
    const d = buildSubagentToolDescription(["opencode-go/kimi-k2"]);
    expect(d).toContain("opencode-go/kimi-k2");
    expect(d).toContain("agent");
  });

  it("registers a tool named subagent", () => {
    expect(load().map((t) => t.name)).toEqual(["subagent"]);
  });

  it("dispatches through the injected runner", async () => {
    const calls: Array<{ parentSessionId: string; toolCallId: string }> = [];
    const stub: SubagentRunner = async (parentSessionId, toolCallId) => {
      calls.push({ parentSessionId, toolCallId });
      return {
        content: [{ type: "text", text: "done" }],
        details: {
          subSessionId: "sub-1",
          parentSessionId: "parent-1",
          parentToolCallId: toolCallId,
        },
      };
    };

    const tool = load({ runner: stub })[0]!;
    const result = await tool.execute(
      "tc-1",
      { task: "do x" },
      undefined,
      undefined,
      { sessionManager: { getSessionId: () => "parent-1" } },
    );

    expect(calls).toEqual([{ parentSessionId: "parent-1", toolCallId: "tc-1" }]);
    expect(result.isError).toBeUndefined();
    expect(result.details.subSessionId).toBe("sub-1");
  });

  it("ignores a runner left on the retired globalThis bridge", async () => {
    const decoy = vi.fn();
    (globalThis as Record<symbol, unknown>)[LEGACY_BRIDGE_KEY] = decoy;
    const injected = vi.fn(successfulRunner);

    const tool = load({ runner: injected })[0]!;
    await tool.execute("tc-2", { task: "do y" }, undefined, undefined, {
      sessionManager: { getSessionId: () => "parent-2" },
    });

    expect(decoy).not.toHaveBeenCalled();
    expect(injected).toHaveBeenCalledOnce();
  });

  it("describes the injected synced models instead of an empty list", () => {
    const tool = load({ models: ["model-gateway/Alpha 1", "model-gateway/Bravo 2"] })[0]!;
    expect(tool.description).toContain(
      "Available models for the optional model param: model-gateway/Alpha 1, model-gateway/Bravo 2.",
    );
    expect(tool.description).not.toContain("an invalid value returns the full list");
  });

  it("returns an error when the reserved agent param is used", async () => {
    const runner = vi.fn(successfulRunner);
    const tool = load({ runner })[0]!;
    const result = await tool.execute(
      "tc-1",
      { task: "do x", agent: "scout" },
      undefined,
      undefined,
      { sessionManager: { getSessionId: () => "pi-parent" } },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("reserved");
    expect(runner).not.toHaveBeenCalled();
  });
});
