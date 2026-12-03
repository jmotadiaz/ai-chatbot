import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Public surface of `coding-agent` (ticket 08 of `.scratch/bridge-rpc-seam/`).
 *
 * The package publishes **only** the subpaths some module actually imports.
 * Before the collapse its `exports` map had 42 entries for 27 modules — 15 of
 * them duplicate pairs pointing at the same file, and only 6 subpaths imported
 * by anything at all — so any internal file could be reached from the outside
 * and nothing recorded which ones were a contract.
 *
 * Why a test instead of trusting the compiler: `tsc` honours `exports`, so it
 * fails a removed subpath in the **Chatbot** (`moduleResolution: "bundler"`)
 * and in any other package that type-checks. It does **not** cover
 * `packages/coding-agent/{extensions,tests,scripts}`: the package's
 * `tsconfig.json` includes only `src`, and `extensions/` is loaded by
 * Pi through **jiti**, which resolves relative filesystem paths without ever
 * consulting `exports`. A subpath import written in one of those trees would
 * therefore be invisible to both `tsc` and ESLint, which has no
 * import-resolution rule. This suite is the only mechanism that sees it.
 *
 * Three contracts:
 *
 * 1. `exports` is exactly the consumed surface — no more, no less, and no file
 *    published under two subpaths (the duplicate-pair rot the collapse removed).
 * 2. Every `coding-agent/…` specifier in the workspace names a declared
 *    subpath, so deleting an export without migrating its consumer fails here
 *    wherever the consumer lives.
 * 3. Inside the package nothing imports itself by subpath: internal modules use
 *    relative imports (what jiti resolves), and the package root is not
 *    published at all.
 */

const SELF = path.basename(fileURLToPath(import.meta.url));
/** `packages/coding-agent` — this file is `tests/unit/architecture/`. */
const PACKAGE_ROOT = path.resolve(import.meta.dirname, "../../..");
const WORKSPACE_ROOT = path.resolve(PACKAGE_ROOT, "../..");

/**
 * The whole public surface: the seam pair added by tickets 02 and 04, the four
 * modules the Chatbot already imported before the collapse
 * (kept under their existing names — no cosmetic renames), and the scenario
 * toolkit of ticket 06 (`./testing`, consumed as a test dependency by the
 * Chatbot's unit tests) plus its standalone server of ticket 07
 * (`./testing/server`, consumed by the Playwright global setup, which answers
 * requests issued by the Next server process).
 */
const EXPECTED_SUBPATHS = [
  "./client",
  "./protocol",
  "./agui/event",
  "./agui/pi-to-agui-translator",
  "./artifacts",
  "./runtime/attached-files",
  "./testing",
  "./testing/server",
];

/** Subpaths whose target-exists check is temporarily waived (none today). */
const PENDING_SOURCE_SUBPATHS = new Set<string>([]);

/** Directories never scanned for specifiers: output, dependencies, prose. */
const SKIP_DIR_NAMES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "docs",
  "vendor",
  // Root-level runtime data: Docker's postgres volume is root-owned (scanning
  // it raises EACCES) and the Playwright artifacts are generated bundles.
  "postgres-data",
  "playwright-report",
  "test-results",
]);
const SCANNED_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js", ".jsx"]);

/**
 * A module specifier naming the package: `from "coding-agent/…"`, `import(...)`,
 * `require(...)`, `vi.mock(...)` or a side-effect `import "coding-agent/…"`.
 * Anchoring on the keyword (instead of matching the bare string) keeps prose,
 * log strings and `path.join("coding-agent", …)` out of the inventory.
 */
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bmock\s*\(\s*)["'`]coding-agent(?<subpath>\/[^"'`\s]*)?["'`]/g;

type PackageManifest = {
  exports?: Record<string, string>;
  main?: string;
  types?: string;
};

function readManifest(): PackageManifest {
  return JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // `.git`, `.next`, `.pnpm-store`, `.worktrees`, `.scratch`, `.pi-*`, …
    if (entry.name.startsWith(".") || SKIP_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name))) yield full;
  }
}

type Hit = { file: string; line: number; subpath: string };

function collectSpecifiers(): Hit[] {
  const hits: Hit[] = [];
  for (const file of walk(WORKSPACE_ROOT)) {
    if (path.basename(file) === SELF) continue; // this contract lives off its own literals
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(SPECIFIER)) {
      hits.push({
        file: path.relative(WORKSPACE_ROOT, file),
        line: source.slice(0, match.index ?? 0).split("\n").length,
        subpath: match.groups?.subpath ?? "",
      });
    }
  }
  return hits;
}

describe("coding-agent public surface", () => {
  it("declares exactly the consumed subpaths, each module under a single name", () => {
    const manifest = readManifest();
    const exportsMap = manifest.exports ?? {};

    expect(Object.keys(exportsMap).sort()).toEqual([...EXPECTED_SUBPATHS].sort());

    // The 15 duplicate pairs (./artifacts ↔ ./artifacts/artifacts, …) cannot come back:
    // one file, one public name.
    const targets = Object.values(exportsMap);
    expect(targets.filter((target, i) => targets.indexOf(target) !== i)).toEqual([]);

    // No package root: the only entry points are the declared subpaths, so
    // `import "coding-agent"` must not resolve and `main`/`types` (ignored by
    // any resolver that honours `exports`) cannot pretend otherwise.
    expect(manifest.main).toBeUndefined();
    expect(manifest.types).toBeUndefined();
  });

  it("points every subpath at a file that exists", () => {
    const missing = Object.entries(readManifest().exports ?? {})
      .filter(([subpath]) => !PENDING_SOURCE_SUBPATHS.has(subpath))
      .filter(([, target]) => !existsSync(path.resolve(PACKAGE_ROOT, target)));
    expect(missing).toEqual([]);
  });

  it("only names declared subpaths from outside the package", () => {
    const declared = new Set(EXPECTED_SUBPATHS);
    const violations = collectSpecifiers()
      .filter((hit) => !hit.file.startsWith("packages/coding-agent/"))
      // A bare `coding-agent` is the package root (subpath ""), which is not published.
      .filter((hit) => !declared.has(`.${hit.subpath}`))
      .map((hit) => `${hit.file}:${hit.line} — "coding-agent${hit.subpath}" is not an exported subpath`);

    expect(violations).toEqual([]);
  });

  it("imports itself relatively, never by subpath (the trees tsc and ESLint cannot see)", () => {
    // The `extensions/` compatibility entrypoints and `tests/`/`scripts/` sit
    // outside the package's `tsconfig.json` root files: a subpath import there
    // would compile nowhere and fail only when Pi loads it at runtime.
    const violations = collectSpecifiers()
      .filter((hit) => hit.file.startsWith("packages/coding-agent/"))
      .map((hit) => `${hit.file}:${hit.line} — use a relative import, not "coding-agent${hit.subpath}"`);

    expect(violations).toEqual([]);
  });
});
