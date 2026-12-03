import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { describe, it, expect } from "vitest";

import { createCodingAgentWorkspace } from "../../../src/workspace/create-coding-agent-workspace";

// The subagent helpers moved with the dissolved facade into the workspace
// (ADR 0017). Tests build their own instance instead of importing module state.
const workspace = createCodingAgentWorkspace();

describe("ensureSubagentSessionsDir", () => {
  it("creates the subagents dir when it is missing", () => {
    const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-sessions-"));
    const dir = workspace.ensureSubagentSessionsDir(sessionsDir);
    expect(dir).toBe(path.join(sessionsDir, "subagents"));
    expect(fs.statSync(dir).isDirectory()).toBe(true);
  });

  it("leaves an existing dir untouched", () => {
    const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-sessions-"));
    const dir = path.join(sessionsDir, "subagents");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "existing.jsonl"), "{}\n");

    expect(workspace.ensureSubagentSessionsDir(sessionsDir)).toBe(dir);
    expect(fs.readdirSync(dir)).toEqual(["existing.jsonl"]);
  });
});

describe("resolveSubagentCwd", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-cwd-"));
  it("defaults to the parent cwd", () => {
    expect(workspace.resolveSubagentCwd(root)).toEqual({ ok: true, cwd: root });
  });
  it("accepts the project root itself as an explicit cwd", () => {
    expect(workspace.resolveSubagentCwd(root, root)).toEqual({ ok: true, cwd: root });
    expect(workspace.resolveSubagentCwd(root, ".")).toEqual({ ok: true, cwd: root });
  });
  it("accepts an existing directory inside the project", () => {
    const wt = path.join(root, ".worktrees", "feat-x");
    fs.mkdirSync(wt, { recursive: true });
    expect(workspace.resolveSubagentCwd(root, ".worktrees/feat-x")).toEqual({ ok: true, cwd: wt });
  });
  it("rejects paths outside the project root", () => {
    const r = workspace.resolveSubagentCwd(root, "..");
    expect(r.ok).toBe(false);
  });
  it("rejects non-existent directories", () => {
    const r = workspace.resolveSubagentCwd(root, "nope");
    expect(r.ok).toBe(false);
  });
});

describe("resolveSubagentModelId", () => {
  const available = ["opencode-go/kimi-k2", "opencode-go/glm-4.6"];
  it("inherits the parent model when no param", () => {
    expect(workspace.resolveSubagentModelId({ provider: "p", id: "m" }, available)).toEqual({ ok: true, modelId: "p/m" });
  });
  it("accepts a strict match", () => {
    expect(workspace.resolveSubagentModelId(undefined, available, "opencode-go/kimi-k2")).toEqual({ ok: true, modelId: "opencode-go/kimi-k2" });
  });
  it("rejects non-matching values with the full list in the error", () => {
    const r = workspace.resolveSubagentModelId(undefined, available, "kimi");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("kimi");
      expect(r.error).toContain("opencode-go/kimi-k2");
      expect(r.error).toContain("opencode-go/glm-4.6");
    }
  });
});
