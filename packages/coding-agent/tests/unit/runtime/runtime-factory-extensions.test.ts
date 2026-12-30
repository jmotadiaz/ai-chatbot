import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

const captured = vi.hoisted(() => ({
  servicesOptions: [] as Array<{ resourceLoaderOptions: Record<string, unknown> }>,
}));

// Light SDK double: `makeCreateRuntime` runs for real, but the heavy service
// assembly is replaced so the test can inspect the per-session loader options.
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createAgentSessionServices: async (options: {
    resourceLoaderOptions: Record<string, unknown>;
    cwd: string;
    agentDir: string;
  }) => {
    captured.servicesOptions.push(options);
    return {
      cwd: options.cwd,
      agentDir: options.agentDir,
      modelRuntime: { getModel: () => undefined },
      settingsManager: {},
      resourceLoader: {
        getSkills: () => ({ skills: [] }),
        getExtensions: () => ({ extensions: [] }),
        getAppendSystemPrompt: () => [],
      },
      diagnostics: [],
    };
  },
  createAgentSessionFromServices: async () => ({
    session: { bindExtensions: async () => {} },
  }),
}));

const { makeCreateRuntime } = await import("../../../src/runtime/runtime-factory");
const { FILE_REFERENCE_PROMPT } = await import(
  "../../../src/runtime/file-reference-prompt"
);
const { MERMAID_DIAGRAMS_PROMPT } = await import(
  "../../../src/runtime/mermaid-diagrams-prompt"
);
const { createCodingAgentWorkspace } = await import(
  "../../../src/workspace/create-coding-agent-workspace"
);
const { getPiPackageExtensionPaths } = await import("../../../src/runtime/pi-packages");
const { createTestWorkerContext } = await import("../../helpers/test-context");

function names(factories: unknown): string[] {
  return (factories as InlineExtension[]).map((extension) =>
    typeof extension === "function" ? "<anonymous>" : extension.name,
  );
}

/**
 * The SDK builds a fresh resource loader per session but does NOT vary its
 * factory list: that is the caller's job. These tests prove the three session
 * paths (parent create, disk reload, Subagent child) all go through the same
 * `makeCreateRuntime` assembly from the workspace's boot-time factories.
 */
describe("per-session extension factory assembly", () => {
  let ctx: ReturnType<typeof createTestWorkerContext>;
  let workspace: ReturnType<typeof createCodingAgentWorkspace>;

  beforeEach(() => {
    captured.servicesOptions.length = 0;
    ctx = createTestWorkerContext();
    workspace = createCodingAgentWorkspace(ctx.workerConfig);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function loaderOptions(includeSubagentExtension?: boolean) {
    const createRuntime = makeCreateRuntime(undefined, {
      runtimeConfig: ctx.workerConfig,
      extensionFactories: workspace.extensionFactories,
      getModelRuntime: async () => ({}) as never,
      ...(includeSubagentExtension === undefined
        ? {}
        : { includeSubagentExtension }),
    });
    await createRuntime({
      cwd: ctx.root,
      sessionManager: { getSessionId: () => "s1" },
    } as never);
    return captured.servicesOptions[0]!.resourceLoaderOptions;
  }

  it("hands parent sessions message-identity plus all workspace factories", async () => {
    const options = await loaderOptions();
    expect(names(options.extensionFactories)).toEqual([
      "message-identity",
      "artifacts",
      "codegraph",
      "commit-attribution",
      "comment-threads",
      "rtk",
      "subagent",
    ]);
    // External packages keep the jiti path route; no first-party path is
    // loaded twice (path + inline factory).
    expect(options.additionalExtensionPaths).toEqual(
      getPiPackageExtensionPaths(ctx.workerConfig),
    );
    expect(options.additionalExtensionPaths).toEqual([]);
  });

  it("keeps message-identity and excludes subagent and comment-threads from a Subagent session", async () => {
    const options = await loaderOptions(false);
    expect(names(options.extensionFactories)).toEqual([
      "message-identity",
      "artifacts",
      "codegraph",
      "commit-attribution",
      "rtk",
    ]);
    expect(names(options.extensionFactories)).not.toContain("subagent");
    expect(names(options.extensionFactories)).not.toContain("comment-threads");
  });

  it("registers message-identity unconditionally even when no workspace factories are supplied", async () => {
    const createRuntime = makeCreateRuntime(undefined, {
      runtimeConfig: ctx.workerConfig,
      getModelRuntime: async () => ({}) as never,
    });
    await createRuntime({
      cwd: ctx.root,
      sessionManager: { getSessionId: () => "s-standalone" },
    } as never);
    expect(names(captured.servicesOptions[0]!.resourceLoaderOptions.extensionFactories)).toEqual([
      "message-identity",
    ]);
  });

  it("appends harness UI formatting prompts (file references and Mermaid diagrams)", async () => {
    const parentOptions = await loaderOptions();
    expect(parentOptions.appendSystemPrompt).toEqual([
      FILE_REFERENCE_PROMPT,
      MERMAID_DIAGRAMS_PROMPT,
    ]);

    captured.servicesOptions.length = 0;
    const subagentOptions = await loaderOptions(false);
    expect(subagentOptions.appendSystemPrompt).toEqual([
      FILE_REFERENCE_PROMPT,
      MERMAID_DIAGRAMS_PROMPT,
    ]);
  });
});
