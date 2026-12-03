import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionFactory,
  InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { setupWorkerGatewayHarness } from "../../helpers/gateway-harness";
import { createTestWorkerContext } from "../../helpers/test-context";
import type { GatewayModelEntry } from "../../../src/runtime/gateway-catalog";
import type { SubagentRunner } from "../../../src/subagent/subagent-types";
import { createCodingAgentWorkspace } from "../../../src/workspace/create-coding-agent-workspace";
import {
  createExtensionFactories,
  SUBAGENT_EXTENSION_NAME,
  type ExtensionWorkspace,
} from "../../../src/workspace/extension-factories";

const GATEWAY_URL = "http://127.0.0.1:4098";
const GATEWAY_KEY = "gw-secret-factories";

function entry(id: string): GatewayModelEntry {
  return {
    id,
    company: "acme",
    isDefault: false,
    contextWindow: 128_000,
    maxTokens: 32_768,
    cost: { input: 0.5, output: 1.5, cacheRead: 0.1, cacheWrite: 0.1 },
    reasoning: false,
    thinkingLevels: [],
    defaultThinkingLevel: null,
    supportedFiles: [],
    supportedOutput: ["text"],
    zeroDataRetention: false,
    temperature: null,
    topP: null,
    topK: null,
  };
}

const CATALOG: GatewayModelEntry[] = [entry("Alpha 1"), entry("Bravo 2")];

/** Official toolkit (ADR 0013): MSW answers the real catalog request. */
const gatewayHarness = setupWorkerGatewayHarness();

function namedFactory(
  factories: readonly InlineExtension[],
  name: string,
): ExtensionFactory {
  const found = factories.find(
    (extension) => typeof extension !== "function" && extension.name === name,
  );
  if (!found || typeof found === "function") {
    throw new Error(`Missing named extension factory: ${name}`);
  }
  return found.factory;
}

interface RegisteredTool {
  description: string;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: { sessionManager: { getSessionId: () => string } },
  ) => Promise<unknown>;
}

function registerSubagentTool(factory: ExtensionFactory): RegisteredTool {
  const tools: RegisteredTool[] = [];
  void factory({
    registerTool: (tool: RegisteredTool) => tools.push(tool),
  } as never);
  return tools[0]!;
}

describe("workspace-capturing extension factories", () => {
  let ctx: ReturnType<typeof createTestWorkerContext>;

  beforeEach(() => {
    ctx = createTestWorkerContext({ gatewayUrl: GATEWAY_URL, apiKey: GATEWAY_KEY });
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it("injects the synced Gateway catalog, not an empty models list", async () => {
    gatewayHarness.use({ catalog: { public: CATALOG } });
    const workspace = createCodingAgentWorkspace(ctx.workerConfig);
    // The factories are built at boot, before the catalog has been synced.
    expect(workspace.catalog.entries).toEqual([]);

    // makeCreateRuntime obtains the shared ModelRuntime (and with it performs
    // the cold-start sync) before the resource loader invokes a factory.
    await workspace.models.get();

    const tool = registerSubagentTool(
      namedFactory(workspace.extensionFactories, SUBAGENT_EXTENSION_NAME),
    );
    expect(tool.description).toContain(
      "Available models for the optional model param: model-gateway/Alpha 1, model-gateway/Bravo 2.",
    );
    expect(tool.description).not.toContain(
      "an invalid value returns the full list of available models",
    );
  });

  it("injects the workspace's runner without publishing it on globalThis", async () => {
    const runner = vi.fn<SubagentRunner>(async (_parent, toolCallId) => ({
      content: [{ type: "text", text: "ok" }],
      details: {
        subSessionId: "sub-1",
        parentSessionId: "parent-1",
        parentToolCallId: toolCallId,
      },
    }));
    const stub: ExtensionWorkspace = {
      config: createCodingAgentWorkspace(ctx.workerConfig).config,
      catalog: { entries: [] },
      runSubagent: runner,
    };

    const tool = registerSubagentTool(
      namedFactory(createExtensionFactories(stub), SUBAGENT_EXTENSION_NAME),
    );
    await tool.execute("tc-1", { task: "do x" }, undefined, undefined, {
      sessionManager: { getSessionId: () => "parent-1" },
    });

    expect(runner).toHaveBeenCalledWith("parent-1", "tc-1", { task: "do x" }, undefined);
    expect(
      (globalThis as Record<symbol, unknown>)[Symbol.for("codingAgent.subagentRunner")],
    ).toBeUndefined();
  });
});
