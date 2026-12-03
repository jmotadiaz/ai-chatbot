import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExecResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerCodegraphExtension, {
  CODEGRAPH_SERVER_INSTRUCTIONS,
  CODEGRAPH_TOOL_NAMES,
  hasCodegraphIndex,
  resolveCodegraphBinary,
  resolveMainWorktreeRoot,
  seedWorktreeCodegraphIndex,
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

  it("disables cleanly when codegraph version is below MIN_CODEGRAPH_VERSION (1.4.0)", async () => {
    const { pi, tools } = createMockPi(async () => ({
      stdout: "1.3.1\n",
      stderr: "",
      code: 0,
      killed: false,
    }));
    await registerCodegraphExtension(pi, "codegraph", () => true);
    expect(tools.size).toBe(0);
  });

  it("gates worktree seeding to codegraph >= 1.6.4 while keeping main-repo explore active on 1.4.x", async () => {
    const seeder = vi.fn(async () => true);
    const { pi, handlers, getActive } = createMockPi(async () => ({
      stdout: "1.4.1\n",
      stderr: "",
      code: 0,
      killed: false,
    }));
    await registerCodegraphExtension(pi, "codegraph", () => false, seeder);

    await handlers.get("session_start")!({}, { cwd: "/repo/.worktrees/feat-old" });
    expect(seeder).not.toHaveBeenCalled();
    expect(getActive()).toEqual(["read", "bash", "edit", "write"]);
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

  it("seeds a linked worktree on session_start and keeps codegraph_explore active", async () => {
    const execMock = vi.fn(async (_bin: string, args: string[]) => {
      if (args[0] === "--version") {
        return { stdout: "1.6.7\n", stderr: "", code: 0, killed: false };
      }
      return { stdout: `ok:${args.join(" ")}`, stderr: "", code: 0, killed: false };
    });
    const seeder = vi.fn(async () => true);

    const { pi, handlers, tools, getActive } = createMockPi(execMock);
    await registerCodegraphExtension(pi, "codegraph", () => false, seeder);

    await handlers.get("session_start")!({}, { cwd: "/repo/.worktrees/feat-x" });
    expect(seeder).toHaveBeenCalledWith("/repo/.worktrees/feat-x");
    expect(getActive()).toContain("codegraph_explore");

    const beforeRes = await handlers.get("before_agent_start")!(
      { systemPrompt: "Base prompt" },
      { cwd: "/repo/.worktrees/feat-x" },
    );
    expect(beforeRes.systemPrompt).toContain(CODEGRAPH_SERVER_INSTRUCTIONS);

    await tools.get("codegraph_explore").execute(
      "id-wt",
      { query: "MySymbol" },
      undefined,
      undefined,
      { cwd: "/repo/.worktrees/feat-x" },
    );
    expect(execMock).toHaveBeenCalledWith(
      "codegraph",
      ["sync", "-q", "/repo/.worktrees/feat-x"],
      expect.any(Object),
    );
  });
});

describe("codegraph worktree index seeding", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks for .codegraph/codegraph.db rather than an empty .codegraph/ directory", () => {
    const dir = makeTempDir("cg-has-index-");
    mkdirSync(path.join(dir, ".codegraph"), { recursive: true });
    writeFileSync(path.join(dir, ".codegraph", ".gitignore"), "*\n!.gitignore\n");

    expect(hasCodegraphIndex(dir)).toBe(false);

    writeFileSync(path.join(dir, ".codegraph", "codegraph.db"), "");
    expect(hasCodegraphIndex(dir)).toBe(true);
  });

  it("resolves the main checkout root for linked worktrees and returns null otherwise", () => {
    const mainRoot = makeTempDir("cg-main-");
    const mainGit = path.join(mainRoot, ".git");
    const wtGitDir = path.join(mainGit, "worktrees", "feat-a");
    mkdirSync(wtGitDir, { recursive: true });
    writeFileSync(path.join(wtGitDir, "commondir"), "../..\n");

    // Nested worktree with relative gitdir
    const nestedWt = path.join(mainRoot, ".worktrees", "feat-a");
    mkdirSync(nestedWt, { recursive: true });
    writeFileSync(path.join(nestedWt, ".git"), "gitdir: ../../.git/worktrees/feat-a\n");

    // Sibling worktree with absolute gitdir
    const siblingWt = makeTempDir("cg-sibling-");
    writeFileSync(path.join(siblingWt, ".git"), `gitdir: ${wtGitDir}\n`);

    // Regular subdirectory inside main repo
    const subdir = path.join(mainRoot, "packages", "app");
    mkdirSync(subdir, { recursive: true });

    expect(resolveMainWorktreeRoot(nestedWt)).toBe(mainRoot);
    expect(resolveMainWorktreeRoot(siblingWt)).toBe(mainRoot);
    expect(resolveMainWorktreeRoot(mainRoot)).toBeNull();
    expect(resolveMainWorktreeRoot(subdir)).toBeNull();
  });

  it("seeds a consistent WAL snapshot without copying daemon files", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const mainRoot = makeTempDir("cg-seed-main-");
    const wtGitDir = path.join(mainRoot, ".git", "worktrees", "feat-b");
    mkdirSync(wtGitDir, { recursive: true });
    writeFileSync(path.join(wtGitDir, "commondir"), "../..\n");

    const mainCgDir = path.join(mainRoot, ".codegraph");
    mkdirSync(mainCgDir, { recursive: true });
    const mainDbPath = path.join(mainCgDir, "codegraph.db");

    // Keep writer open in WAL mode so recent inserts live in -wal
    const writer = new DatabaseSync(mainDbPath);
    writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE symbols (name TEXT);");
    writer.prepare("INSERT INTO symbols (name) VALUES (?)").run("seededSymbol");

    // Simulate live daemon metadata files that must never be copied
    writeFileSync(path.join(mainCgDir, "daemon.pid"), "99999");
    writeFileSync(path.join(mainCgDir, "codegraph.lock"), "locked");

    const worktreeRoot = path.join(mainRoot, ".worktrees", "feat-b");
    mkdirSync(worktreeRoot, { recursive: true });
    writeFileSync(path.join(worktreeRoot, ".git"), `gitdir: ${wtGitDir}\n`);

    try {
      const seeded = await seedWorktreeCodegraphIndex(worktreeRoot);
      expect(seeded).toBe(true);
    } finally {
      writer.close();
    }

    const seededDbPath = path.join(worktreeRoot, ".codegraph", "codegraph.db");
    expect(existsSync(seededDbPath)).toBe(true);
    expect(existsSync(path.join(worktreeRoot, ".codegraph", "daemon.pid"))).toBe(false);
    expect(existsSync(path.join(worktreeRoot, ".codegraph", "codegraph.lock"))).toBe(false);
    expect(readFileSync(path.join(worktreeRoot, ".codegraph", ".gitignore"), "utf8")).toBe("*\n");

    const reader = new DatabaseSync(seededDbPath, { readOnly: true });
    try {
      const rows = reader.prepare("SELECT name FROM symbols").all() as Array<{ name: string }>;
      expect(rows.map((r) => r.name)).toEqual(["seededSymbol"]);
    } finally {
      reader.close();
    }
  });

  it("returns false when the main checkout has no codegraph.db", async () => {
    const mainRoot = makeTempDir("cg-no-db-");
    const wtGitDir = path.join(mainRoot, ".git", "worktrees", "feat-c");
    mkdirSync(wtGitDir, { recursive: true });
    writeFileSync(path.join(wtGitDir, "commondir"), "../..\n");

    const worktreeRoot = path.join(mainRoot, ".worktrees", "feat-c");
    mkdirSync(worktreeRoot, { recursive: true });
    writeFileSync(path.join(worktreeRoot, ".git"), `gitdir: ${wtGitDir}\n`);

    expect(await seedWorktreeCodegraphIndex(worktreeRoot)).toBe(false);
    expect(hasCodegraphIndex(worktreeRoot)).toBe(false);
  });
});
