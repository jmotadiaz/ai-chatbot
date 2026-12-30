import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import {
  BUILTIN_SKILLS_DIR,
  getBuiltinSkillPaths,
  getFirstPartySkillPaths,
  getPiPackageExtensionPaths,
  getPiPackagePath,
  type PiPackage,
} from "../../../src/runtime/pi-packages";
import { PACKAGE_ROOT } from "../../../src/runtime/paths";
import { createCodingAgentWorkspace } from "../../../src/workspace/create-coding-agent-workspace";
import {
  createExtensionFactories,
  selectExtensionFactories,
} from "../../../src/workspace/extension-factories";
import { MESSAGE_IDENTITY_EXTENSION_NAME } from "../../../src/extensions/message-identity/index";

// Implementations live in the worker's own module graph; `extensions/` holds
// only compatibility entrypoints and is no longer handed to jiti.
const EXTENSIONS_DIR = join(PACKAGE_ROOT, "src", "extensions");

function factoryNames(factories: readonly InlineExtension[]): string[] {
  return factories.map((extension) =>
    typeof extension === "function" ? "<anonymous>" : extension.name,
  );
}

describe("first-party factories and external extension paths", () => {
  it("registers a named factory for every first-party extension", () => {
    const directories = readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && existsSync(join(EXTENSIONS_DIR, entry.name, "index.ts")),
      )
      .map((entry) => entry.name)
      .sort();

    // Boot-time closures cover the workspace-bound extensions, while
    // `message-identity` is registered unconditionally by `makeCreateRuntime`
    // so standalone registries and subagents always receive it too.
    const workspace = createCodingAgentWorkspace();
    expect(
      [...factoryNames(workspace.extensionFactories), MESSAGE_IDENTITY_EXTENSION_NAME].sort(),
    ).toEqual(directories);
  });

  it("keeps first-party paths out of additionalExtensionPaths", () => {
    // External packages alone keep the jiti path route. PI_PACKAGES is empty
    // today, so the loader receives no first-party `index.ts` at all.
    expect(getPiPackageExtensionPaths()).toEqual([]);
  });

  it("assembles the factory list per session", () => {
    const factories = createExtensionFactories(createCodingAgentWorkspace());
    expect(factoryNames(selectExtensionFactories(factories))).toEqual([
      "artifacts",
      "codegraph",
      "commit-attribution",
      "comment-threads",
      "rtk",
      "subagent",
    ]);
    expect(
      factoryNames(selectExtensionFactories(factories, { includeSubagentExtension: false })),
    ).toEqual(["artifacts", "codegraph", "commit-attribution", "rtk"]);
  });

  it("first-party extensions ship no skills dirs (built-in skills only)", () => {
    expect(getFirstPartySkillPaths()).toEqual([]);
  });

  it("discovers built-in skills directory and built-in skills", () => {
    const builtinPaths = getBuiltinSkillPaths();
    expect(builtinPaths).toEqual([BUILTIN_SKILLS_DIR]);
    expect(existsSync(join(BUILTIN_SKILLS_DIR, "writing-prompties", "SKILL.md"))).toBe(true);
    expect(existsSync(join(BUILTIN_SKILLS_DIR, "prototype", "SKILL.md"))).toBe(true);
    expect(existsSync(join(BUILTIN_SKILLS_DIR, "prototype", "LOGIC.md"))).toBe(true);
    expect(existsSync(join(BUILTIN_SKILLS_DIR, "prototype", "UI.md"))).toBe(true);
  });
});

describe("subagent runtime resource loading", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = join(tmpdir(), `subagent-resources-test-${crypto.randomUUID()}`);
    mkdirSync(tmpRoot, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("loads exactly the built-in skills and no subagent extension", async () => {
    const agentDir = join(tmpRoot, "agent");
    const cwd = join(tmpRoot, "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });

    // Child runtimes are built with includeSubagentExtension: false, so the
    // orchestrator's `subagent` tool never reaches a child. Skills come only
    // from the built-in directory; first-party extensions ship no skills dirs.
    // `noSkills: true` drops machine-global (user-installed) skills so the
    // assertion covers the harness-owned composition, not this host's setup.
    const extensionFactories = selectExtensionFactories(
      createExtensionFactories(createCodingAgentWorkspace()),
      { includeSubagentExtension: false },
    );
    const extensionPaths = getPiPackageExtensionPaths();
    const skillPaths = [...getBuiltinSkillPaths(), ...getFirstPartySkillPaths()];

    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      noSkills: true,
      additionalExtensionPaths: extensionPaths,
      extensionFactories,
      additionalSkillPaths: skillPaths,
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      resourceLoader,
      sessionManager: SessionManager.inMemory(cwd),
      noTools: "all",
    });

    await session.bindExtensions({ mode: "rpc" });

    const skillNames = resourceLoader
      .getSkills()
      .skills.map((s) => s.name)
      .sort();
    expect(skillNames).toEqual([
      "mobile-first-artifacts",
      "prototype",
      "writing-prompties",
    ]);
    expect(skillPaths).toEqual([BUILTIN_SKILLS_DIR]);
    expect(extensionPaths).toEqual([]);

    // Named inline extensions are legible at startup, and the delegation tool
    // is absent from this child session's loader.
    const inlinePaths = resourceLoader
      .getExtensions()
      .extensions.map((extension) => extension.path)
      .filter((path) => path.startsWith("<inline:"));
    expect(inlinePaths).toEqual([
      "<inline:artifacts>",
      "<inline:codegraph>",
      "<inline:commit-attribution>",
      "<inline:rtk>",
    ]);
    expect(inlinePaths).not.toContain("<inline:comment-threads>");

    session.dispose();
  });
});

describe("Pi package extension entrypoints (generic helper)", () => {
  const dummyPkg: PiPackage = {
    name: "dummy-pkg",
    repo: "https://example.com/dummy.git",
    defaultRef: "v1.0.0",
    extensionEntrypoints: [".pi/extensions/dummy.ts"],
  };
  let tmpRoot: string;
  let manifestPath: string;
  let extensionPath: string;

  beforeEach(() => {
    tmpRoot = join(tmpdir(), `pkg-paths-test-${crypto.randomUUID()}`);

    // DI through parameters (ADR 0011 §6): the checkout lives in the test's
    // sandbox, with no process.env involved.
    const checkout = getPiPackagePath(dummyPkg, { piPackagesDir: tmpRoot });
    manifestPath = join(checkout, "package.json");
    extensionPath = join(checkout, ".pi", "extensions", "dummy.ts");
    mkdirSync(dirname(extensionPath), { recursive: true });
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          name: "dummy-pkg",
          pi: {
            extensions: ["./.pi/extensions/dummy.ts"],
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(extensionPath, "export default function () {}\n");
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("handles package extension discovery when packages are defined", () => {
    expect(readFileSync(manifestPath, "utf-8")).toContain("dummy-pkg");
    expect(getPiPackageExtensionPaths({ piPackagesDir: tmpRoot })).toEqual([]);
    // The Environment default was not touched: PI_PACKAGES is still empty, so
    // even if it resolves the package's `.pi-test` it exposes no entries.
    expect(getPiPackageExtensionPaths()).toEqual([]);
  });
});
