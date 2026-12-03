import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type {
  BashToolCallEvent,
  ExtensionAPI,
  ToolCallEvent,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";

const RTK_TIMEOUT_MS = 2_000;
const MIN_SUPPORTED_RTK_MINOR = 23;
const PIPE_MIN_CHARS = 1_500;
const READ_OUTLINE_MIN_LINES = 350;
const LOCKFILE_MIN_LINES = 100;
const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "Cargo.lock",
]);
const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".kt",
  ".scala",
]);

/**
 * Local type guard to avoid importing the full `@earendil-works/pi-coding-agent`
 * value barrel at extension load time.
 */
function isBashToolCallEvent(event: ToolCallEvent): event is BashToolCallEvent {
  return event.toolName === "bash";
}

function parseSemver(raw: string): [number, number, number] | null {
  const match = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

export function resolveRtkBinary(
  pathExists: (candidate: string) => boolean = existsSync,
): string {
  const localFallback = path.join(homedir(), ".local", "bin", "rtk");
  if (pathExists(localFallback)) return localFallback;
  return "rtk";
}

export type RewriteOutcome =
  | { action: "rewrite"; command: string }
  | { action: "block"; reason: string }
  | { action: "passthrough" };

export async function rewriteBashCommand(
  pi: ExtensionAPI,
  rtkBin: string,
  cmd: string,
  signal?: AbortSignal,
): Promise<RewriteOutcome> {
  const result = await pi.exec(rtkBin, ["rewrite", cmd], {
    timeout: RTK_TIMEOUT_MS,
    signal,
  });
  if (result.killed) return { action: "passthrough" };

  if (result.code === 2) {
    const reason = result.stdout.trim() || result.stderr.trim();
    return reason ? { action: "block", reason } : { action: "passthrough" };
  }

  if (result.code !== 0 && result.code !== 3) {
    return { action: "passthrough" };
  }

  const rewritten = result.stdout.trim();
  if (!rewritten || rewritten === cmd) {
    return { action: "passthrough" };
  }

  return { action: "rewrite", command: rewritten };
}

function pipeFilterForTool(toolName: string): "grep" | "find" | null {
  if (toolName === "grep") return "grep";
  if (toolName === "find") return "find";
  return null;
}

function countLines(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function resolveToolPath(rawPath: unknown, cwd?: string): string | null {
  if (typeof rawPath !== "string" || rawPath.trim() === "") return null;
  if (path.isAbsolute(rawPath)) return rawPath;
  return cwd ? path.resolve(cwd, rawPath) : rawPath;
}

export interface PipeResult {
  stdout: string;
  code: number;
  killed: boolean;
}

export async function execRtkPipe(
  rtkBin: string,
  filter: "grep" | "find" | "log",
  input: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<PipeResult> {
  const timeoutMs = options.timeoutMs ?? RTK_TIMEOUT_MS;
  return new Promise((resolve) => {
    const proc = spawn(rtkBin, ["pipe", "-f", filter], {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let killed = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, code, killed });
    };

    const killProc = () => {
      if (!killed) {
        killed = true;
        proc.kill("SIGTERM");
      }
    };

    const onAbort = () => killProc();

    if (options.signal) {
      if (options.signal.aborted) {
        killProc();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    if (timeoutMs > 0) {
      timer = setTimeout(killProc, timeoutMs);
    }

    proc.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    proc.on("error", () => finish(1));
    proc.on("close", (code) => finish(code ?? 1));

    proc.stdin?.on("error", () => {
      // Ignore EPIPE if rtk exits early.
    });
    proc.stdin?.end(input);
  });
}

/**
 * First-party RTK extension for `@earendil-works/pi-coding-agent`.
 *
 * Adapts the official `rtk init --agent pi` hook into the worker's
 * first-party extensions directory so every session and subagent uses `rtk`
 * deterministically without prompt instructions:
 * - `tool_call` (`bash`): delegates command rewriting to `rtk rewrite`.
 * - `tool_result` (`grep` / `find`): pipes large native tool outputs through
 *   `rtk pipe` with a strict never-worse size guard.
 */
export default async function registerRtkExtension(
  pi: ExtensionAPI,
  rtkBin: string = resolveRtkBinary(),
  pipeRunner: typeof execRtkPipe = execRtkPipe,
): Promise<void> {
  let versionResult: Awaited<ReturnType<ExtensionAPI["exec"]>>;
  try {
    versionResult = await pi.exec(rtkBin, ["--version"], { timeout: RTK_TIMEOUT_MS });
  } catch (err) {
    console.warn("[rtk] failed to probe rtk binary; extension disabled", err);
    return;
  }

  if (versionResult.code !== 0) {
    console.warn("[rtk] rtk binary not found or failed --version; extension disabled");
    return;
  }

  const parsed = parseSemver(versionResult.stdout.replace(/^rtk\s+/, ""));
  if (parsed) {
    const [major, minor] = parsed;
    if (major === 0 && minor < MIN_SUPPORTED_RTK_MINOR) {
      console.warn(
        `[rtk] rtk ${parsed.join(".")} is too old (need >= 0.23.0); extension disabled`,
      );
      return;
    }
  }

  pi.on("tool_call", async (event, ctx) => {
    try {
      if (!isBashToolCallEvent(event)) return;
      if (process.env.RTK_DISABLED === "1") return;

      const cmd = event.input.command;
      if (typeof cmd !== "string" || cmd.trim() === "") return;
      if (cmd.trimStart().startsWith("rtk ")) return;

      const outcome = await rewriteBashCommand(pi, rtkBin, cmd, ctx.signal);
      if (outcome.action === "rewrite") {
        event.input.command = outcome.command;
      } else if (outcome.action === "block") {
        return { block: true, reason: outcome.reason };
      }
    } catch (err) {
      console.warn("[rtk] unexpected error in tool_call handler; passing through", err);
    }
  });

  pi.on("tool_result", async (event: ToolResultEvent, ctx) => {
    try {
      if (process.env.RTK_DISABLED === "1") return;
      if (event.isError) return;

      if (!Array.isArray(event.content) || event.content.length !== 1) return;
      const onlyPart = event.content[0];
      if (!onlyPart || onlyPart.type !== "text") return;

      if (event.toolName === "read") {
        // Only condense whole-file reads; ranged reads (offset/limit) stay verbatim.
        const input = event.input as {
          path?: unknown;
          offset?: unknown;
          limit?: unknown;
        };
        if (input.offset !== undefined || input.limit !== undefined) return;

        const filePath = resolveToolPath(input.path, ctx?.cwd);
        if (!filePath) return;

        const base = path.basename(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const lineCount = countLines(onlyPart.text);

        if (LOCKFILE_BASENAMES.has(base) && lineCount > LOCKFILE_MIN_LINES) {
          const res = await pi.exec(
            rtkBin,
            ["read", "-l", "aggressive", "-m", "60", filePath],
            { timeout: RTK_TIMEOUT_MS, signal: ctx.signal },
          );
          if (res.killed || res.code !== 0) return;
          const nextText = `${res.stdout.trimEnd()}\n\n[rtk: lockfile condensed (${lineCount} lines total). Use read with offset/limit for specific lines.]`;
          if (res.stdout.trim() && nextText.length < onlyPart.text.length) {
            return { content: [{ type: "text" as const, text: nextText }] };
          }
          return;
        }

        if (ext === ".log" && onlyPart.text.length >= PIPE_MIN_CHARS) {
          const filtered = await pipeRunner(rtkBin, "log", onlyPart.text, {
            timeoutMs: RTK_TIMEOUT_MS,
            signal: ctx.signal,
          });
          if (filtered.killed || filtered.code !== 0) return;
          if (
            filtered.stdout.trim() &&
            filtered.stdout.length < onlyPart.text.length
          ) {
            return { content: [{ type: "text" as const, text: filtered.stdout }] };
          }
          return;
        }

        if (CODE_EXTENSIONS.has(ext) && lineCount > READ_OUTLINE_MIN_LINES) {
          const res = await pi.exec(
            rtkBin,
            ["read", "-m", "120", "-n", filePath],
            { timeout: RTK_TIMEOUT_MS, signal: ctx.signal },
          );
          if (res.killed || res.code !== 0) return;
          const nextText = `${res.stdout.trimEnd()}\n\n[rtk: condensed structural outline (${lineCount} lines total). Use read with offset/limit to inspect specific ranges.]`;
          if (res.stdout.trim() && nextText.length < onlyPart.text.length) {
            return { content: [{ type: "text" as const, text: nextText }] };
          }
        }
        return;
      }

      const filter = pipeFilterForTool(event.toolName);
      if (!filter) return;
      if (onlyPart.text.length < PIPE_MIN_CHARS) return;

      const filtered = await pipeRunner(rtkBin, filter, onlyPart.text, {
        timeoutMs: RTK_TIMEOUT_MS,
        signal: ctx.signal,
      });
      if (filtered.killed || filtered.code !== 0) return;

      const nextText = filtered.stdout;
      if (!nextText.trim() || nextText.length >= onlyPart.text.length) return;

      return {
        content: [{ type: "text" as const, text: nextText }],
      };
    } catch (err) {
      console.warn("[rtk] unexpected error in tool_result handler; passing through", err);
    }
  });
}
