import { describe, expect, it, vi } from "vitest";
import type { ExecResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerCodegraphExtension, {
  CODEGRAPH_SERVER_INSTRUCTIONS,
  CODEGRAPH_TOOL_NAMES,
  resolveCodegraphBinary,
} from "../../../src/extensions/codegraph/index";

type Handler = (event: any, ctx: any) => Promise<any>;

function createMockPi(
  execImpl: (bin: string, args: string[]) => Promise<ExecResult>,
) {
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, any>();
  let activeTools = ["read", "bash", "edit", "write"];

  const pi = {
    exec: vi.fn(execImpl),
    on: vi.fn((name: string, handler: Handler) => {
      handlers.set(name, handler);
    }),
    registerTool: vi.fn((tool: any) => {
      tools.set(tool.name, tool);
      if (!activeTools.includes(tool.name)) {
        activeTools = [...activeTools, tool.name];
      }
    }),
    getActiveTools: vi.fn(() => [...activeTools]),
    setActiveTools: vi.fn((next: string[]) => {
      activeTools = [...next];
    }),
  } as unknown as ExtensionAPI;

  return {
    pi,
    handlers,
    tools,
    getActive: () => activeTools,
  };
}

describe("codegraph extension", () => {
  it("resolves ~/.local/bin/codegraph when present and falls back to PATH", () => {
    expect(resolveCodegraphBinary((p) => p.endsWith("/.local/bin/codegraph"))).toMatch(
      /\/\.local\/bin\/codegraph$/,
    );
    expect(resolveCodegraphBinary(() => false)).toBe("codegraph");
  });

  it("disables cleanly when codegraph binary is missing", async () => {
    const { pi, tools } = createMockPi(async () => ({
      stdout: "",
      stderr: "not found",
      code: 127,
      killed: false,
    }));
    await registerCodegraphExtension(pi, "codegraph", () => true);
    expect(tools.size).toBe(0);
  });

  it("strips codegraph_explore and skips instructions when .codegraph/ is absent", async () => {
    const { pi, handlers, getActive } = createMockPi(async () => ({
      stdout: "1.4.1\n",
      stderr: "",
      code: 0,
      killed: false,
    }));
    await registerCodegraphExtension(pi, "codegraph", () => false);

    expect([...CODEGRAPH_TOOL_NAMES]).toEqual(["codegraph_explore"]);
    expect(getActive()).toContain("codegraph_explore");

    await handlers.get("session_start")!({}, { cwd: "/no-index" });
    expect(getActive()).toEqual(["read", "bash", "edit", "write"]);

    const beforeRes = await handlers.get("before_agent_start")!(
      { systemPrompt: "Base prompt" },
      { cwd: "/no-index" },
    );
    expect(beforeRes).toBeUndefined();
  });

  it("keeps codegraph_explore, injects SERVER_INSTRUCTIONS, and syncs lazily after edit/write", async () => {
    const execMock = vi.fn(async (_bin: string, args: string[]) => {
      if (args[0] === "--version") {
        return { stdout: "1.4.1\n", stderr: "", code: 0, killed: false };
      }
      return { stdout: `ok:${args.join(" ")}`, stderr: "", code: 0, killed: false };
    });

    const { pi, handlers, tools, getActive } = createMockPi(execMock);
    await registerCodegraphExtension(pi, "codegraph", () => true);
    await handlers.get("session_start")!({}, { cwd: "/repo" });
    expect(getActive()).toContain("codegraph_explore");

    const beforeRes = await handlers.get("before_agent_start")!(
      { systemPrompt: "Base prompt" },
      { cwd: "/repo" },
    );
    expect(beforeRes.systemPrompt).toContain("Base prompt");
    expect(beforeRes.systemPrompt).toContain(CODEGRAPH_SERVER_INSTRUCTIONS);

    const exploreRes = await tools.get("codegraph_explore").execute(
      "id1",
      { query: "registerRtkExtension" },
      undefined,
      undefined,
      { cwd: "/repo" },
    );
    expect(execMock).toHaveBeenCalledWith(
      "codegraph",
      ["sync", "-q", "/repo"],
      expect.any(Object),
    );
    expect(execMock).toHaveBeenCalledWith(
      "codegraph",
      ["explore", "-p", "/repo", "registerRtkExtension"],
      expect.any(Object),
    );
    expect(exploreRes.content[0].text).toContain("ok:explore");

    // Subsequent call without edit/write skips sync and honors explicit maxFiles
    execMock.mockClear();
    await tools.get("codegraph_explore").execute(
      "id2",
      { query: "Foo Bar", maxFiles: 4 },
      undefined,
      undefined,
      { cwd: "/repo" },
    );
    expect(execMock).not.toHaveBeenCalledWith(
      "codegraph",
      ["sync", "-q", "/repo"],
      expect.any(Object),
    );
    expect(execMock).toHaveBeenCalledWith(
      "codegraph",
      ["explore", "-p", "/repo", "--max-files", "4", "Foo", "Bar"],
      expect.any(Object),
    );

    // edit marks index dirty -> next codegraph_explore call syncs again
    await handlers.get("tool_result")!(
      { toolName: "edit", isError: false },
      { cwd: "/repo" },
    );
    execMock.mockClear();
    await tools.get("codegraph_explore").execute(
      "id3",
      { query: "Baz" },
      undefined,
      undefined,
      { cwd: "/repo" },
    );
    expect(execMock).toHaveBeenCalledWith(
      "codegraph",
      ["sync", "-q", "/repo"],
      expect.any(Object),
    );
  });
});
