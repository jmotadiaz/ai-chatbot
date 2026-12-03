import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatSemver, isSemverAtLeast, parseSemver, type Semver } from "../semver";
import {
  CODEGRAPH_DB_RELATIVE_PATH,
  resolveMainWorktreeRoot,
  seedWorktreeCodegraphIndex,
} from "./worktree-seed";

export { CODEGRAPH_DB_RELATIVE_PATH, resolveMainWorktreeRoot, seedWorktreeCodegraphIndex };

const CODEGRAPH_TIMEOUT_MS = 10_000;
const SYNC_TIMEOUT_MS = 15_000;

/** Minimum CodeGraph CLI version exposing `codegraph explore`. */
export const MIN_CODEGRAPH_VERSION: Semver = [1, 4, 0];
/** Minimum CodeGraph CLI version where worktree seeding is enabled (auto-exiting daemons + fast incremental sync). */
export const MIN_WORKTREE_SEED_VERSION: Semver = [1, 6, 4];

export const CODEGRAPH_TOOL_NAMES = new Set(["codegraph_explore"]);

export const CODEGRAPH_SERVER_INSTRUCTIONS = `## CodeGraph — code intelligence over an indexed knowledge graph

\`codegraph_explore\` is a SQLite knowledge graph of every symbol, edge, and file in the workspace and is **\`read\`-equivalent**. It takes either a natural-language question or symbol/file names and returns **verbatim, line-numbered source** (safe to \`edit\` from) PLUS call paths and a blast-radius summary.

- **Call \`codegraph_explore\` BEFORE \`read\` or \`grep\`** for indexed code ("how does X work", architecture, bugs, where/what is X, or symbols you are about to edit). One call usually replaces a multi-step \`grep\` + \`read\` loop.
- **Treat shown source as already \`read\`** — do not re-open those files with \`read\` unless you need a section that was omitted.
- **Trust \`codegraph_explore\` results** — do not re-verify them with \`grep\`. Keep \`read\`/\`grep\` for unindexed files (markdown, docs, configs, JSON, logs).`;

export function resolveCodegraphBinary(
  pathExists: (candidate: string) => boolean = existsSync,
): string {
  const localFallback = path.join(homedir(), ".local", "bin", "codegraph");
  if (pathExists(localFallback)) return localFallback;
  return "codegraph";
}

export function hasCodegraphIndex(
  cwd: string,
  pathExists: (candidate: string) => boolean = existsSync,
): boolean {
  return pathExists(path.join(cwd, CODEGRAPH_DB_RELATIVE_PATH));
}

const ExploreParams = Type.Object({
  query: Type.String({
    description:
      'Symbol names, file names, or short code terms to explore (e.g., "AuthService loginUser session-manager", "GraphTraverser BFS impact traversal.ts"). For a flow question, name the symbols spanning the flow. A natural-language question works too.',
  }),
  maxFiles: Type.Optional(
    Type.Number({
      description:
        "Maximum number of files to include source code from (omit for adaptive project-sized default)",
    }),
  ),
});

/** Pi's tool result contract also carries `details`, even for text-only tools. */
function formatExecOutput(
  stdout: string,
  stderr: string,
  code: number,
  killed: boolean,
): {
  content: [{ type: "text"; text: string }];
  details: { code: number };
  isError?: boolean;
} {
  if (killed) {
    return {
      content: [{ type: "text", text: "codegraph command timed out or was aborted." }],
      details: { code },
      isError: true,
    };
  }
  const text = stdout.trim() || stderr.trim() || `(no output, exit code ${code})`;
  if (code !== 0) {
    return { content: [{ type: "text", text }], details: { code }, isError: true };
  }
  return { content: [{ type: "text", text }], details: { code } };
}

/**
 * First-party CodeGraph extension for `@earendil-works/pi-coding-agent`.
 *
 * Aligns with the official CodeGraph MCP surface: exposes `codegraph_explore`
 * alone and injects compact `SERVER_INSTRUCTIONS` via `before_agent_start`
 * only when `.codegraph/codegraph.db` exists in `ctx.cwd` (or can be seeded
 * from the main checkout's index for a linked git worktree).
 */
export default async function registerCodegraphExtension(
  pi: ExtensionAPI,
  codegraphBin: string = resolveCodegraphBinary(),
  indexChecker: (cwd: string) => boolean = hasCodegraphIndex,
  worktreeSeeder: (cwd: string) => Promise<boolean> = seedWorktreeCodegraphIndex,
): Promise<void> {
  let versionResult: Awaited<ReturnType<ExtensionAPI["exec"]>>;
  try {
    versionResult = await pi.exec(codegraphBin, ["--version"], {
      timeout: 2_000,
    });
    if (versionResult.code !== 0) {
      console.warn("[codegraph] binary failed --version; extension disabled");
      return;
    }
  } catch (err) {
    console.warn("[codegraph] binary not found; extension disabled", err);
    return;
  }

  const parsedVersion = parseSemver(versionResult.stdout);
  if (parsedVersion && !isSemverAtLeast(parsedVersion, MIN_CODEGRAPH_VERSION)) {
    console.warn(
      `[codegraph] codegraph ${formatSemver(parsedVersion)} is too old (need >= ${formatSemver(MIN_CODEGRAPH_VERSION)}); extension disabled`,
    );
    return;
  }

  const canSeedWorktree =
    parsedVersion !== null && isSemverAtLeast(parsedVersion, MIN_WORKTREE_SEED_VERSION);
  if (parsedVersion && !canSeedWorktree) {
    console.warn(
      `[codegraph] codegraph ${formatSemver(parsedVersion)} < ${formatSemver(MIN_WORKTREE_SEED_VERSION)}; worktree index seeding disabled`,
    );
  }

  let needsSync = true;
  const seededCwds = new Set<string>();
  const isIndexed = (cwd: string): boolean => seededCwds.has(cwd) || indexChecker(cwd);

  const ensureSynced = async (cwd: string, signal?: AbortSignal) => {
    if (!needsSync) return;
    needsSync = false;
    try {
      await pi.exec(codegraphBin, ["sync", "-q", cwd], {
        timeout: SYNC_TIMEOUT_MS,
        signal,
      });
    } catch {
      // Fail open: run explore against existing index if sync fails.
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    const cwd = ctx?.cwd;
    if (cwd && !isIndexed(cwd) && canSeedWorktree) {
      if (await worktreeSeeder(cwd)) {
        seededCwds.add(cwd);
      }
    }
    if (!cwd || !isIndexed(cwd)) {
      const active = pi.getActiveTools();
      const filtered = active.filter((name) => !CODEGRAPH_TOOL_NAMES.has(name));
      if (filtered.length !== active.length) {
        pi.setActiveTools(filtered);
      }
      return;
    }
    needsSync = true;
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const cwd = ctx?.cwd;
    if (!cwd || !isIndexed(cwd)) return;

    const basePrompt = event.systemPrompt ?? "";
    const systemPrompt = basePrompt
      ? `${basePrompt}\n\n${CODEGRAPH_SERVER_INSTRUCTIONS}`
      : CODEGRAPH_SERVER_INSTRUCTIONS;
    return { systemPrompt };
  });

  pi.on("tool_result", async (event) => {
    if (!event.isError && (event.toolName === "edit" || event.toolName === "write")) {
      needsSync = true;
    }
  });

  pi.registerTool({
    name: "codegraph_explore",
    label: "CodeGraph Explore",
    description:
      "PRIMARY TOOL — call FIRST for almost any question OR before an edit: how does X work, architecture, a bug, where/what is X, surveying an area, or the symbols you are about to change. Returns the verbatim source of the relevant symbols grouped by file in ONE capped call (Read-equivalent — treat the shown source as already Read; do NOT re-open those files), plus the call path among them. Query can be a natural-language question OR a bag of symbol/file names. Usually the ONLY call you need — more accurate context, in far fewer tokens and round-trips than a search/Read/Grep loop.",
    parameters: ExploreParams,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const terms = params.query.trim().split(/\s+/).filter(Boolean);
      if (terms.length === 0) {
        return {
          content: [{ type: "text" as const, text: "Provide a query or symbol names." }],
          details: { query: params.query },
          isError: true,
        };
      }
      await ensureSynced(ctx.cwd, signal);
      const args = ["explore", "-p", ctx.cwd];
      if (params.maxFiles !== undefined) {
        const maxFiles = Math.max(1, Math.min(20, Math.round(params.maxFiles)));
        args.push("--max-files", String(maxFiles));
      }
      args.push(...terms);
      const res = await pi.exec(codegraphBin, args, {
        timeout: CODEGRAPH_TIMEOUT_MS,
        signal,
      });
      return formatExecOutput(res.stdout, res.stderr, res.code, res.killed);
    },
  });
}
