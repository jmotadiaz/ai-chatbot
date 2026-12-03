import { describe, expect, it, vi } from "vitest";
import type {
  ExecResult,
  ExtensionAPI,
  ToolCallEvent,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import registerRtkExtension, {
  resolveRtkBinary,
  type PipeResult,
} from "../../../src/extensions/rtk/index";

type Handler = (event: any, ctx: any) => Promise<any>;

function createMockPi(
  execImpl: (cmd: string, args: string[]) => Promise<ExecResult>,
) {
  const handlers = new Map<string, Handler>();
  const pi = {
    exec: vi.fn(execImpl),
    on: vi.fn((eventName: string, handler: Handler) => {
      handlers.set(eventName, handler);
    }),
  } as unknown as ExtensionAPI;

  return { pi, handlers };
}

describe("rtk extension", () => {
  it("resolves ~/.local/bin/rtk when present and falls back to PATH", () => {
    expect(resolveRtkBinary((p) => p.endsWith("/.local/bin/rtk"))).toMatch(
      /\/\.local\/bin\/rtk$/,
    );
    expect(resolveRtkBinary(() => false)).toBe("rtk");
  });

  it("disables cleanly when rtk binary is missing or too old", async () => {
    const missing = createMockPi(async () => ({
      stdout: "",
      stderr: "not found",
      code: 127,
      killed: false,
    }));
    await registerRtkExtension(missing.pi, "rtk");
    expect(missing.handlers.size).toBe(0);

    const tooOld = createMockPi(async () => ({
      stdout: "rtk 0.22.0\n",
      stderr: "",
      code: 0,
      killed: false,
    }));
    await registerRtkExtension(tooOld.pi, "rtk");
    expect(tooOld.handlers.size).toBe(0);
  });

  it("rewrites bash commands on exit 0/3, blocks on exit 2, and passes through on exit 1", async () => {
    const { pi, handlers } = createMockPi(async (_bin, args) => {
      if (args[0] === "--version") {
        return { stdout: "rtk 1.2.0\n", stderr: "", code: 0, killed: false };
      }
      const cmd = args[1];
      if (cmd === "git status") {
        return { stdout: "rtk git status\n", stderr: "", code: 0, killed: false };
      }
      if (cmd === "cd /tmp && rg foo") {
        return {
          stdout: "cd /tmp && rtk rg foo\n",
          stderr: "",
          code: 3,
          killed: false,
        };
      }
      if (cmd === "rm -rf /") {
        return {
          stdout: "blocked by policy\n",
          stderr: "",
          code: 2,
          killed: false,
        };
      }
      return { stdout: "", stderr: "", code: 1, killed: false };
    });

    await registerRtkExtension(pi, "rtk");
    const onToolCall = handlers.get("tool_call")!;
    expect(onToolCall).toBeDefined();

    const gitEvent = {
      toolName: "bash",
      input: { command: "git status" },
    } as unknown as ToolCallEvent;
    await onToolCall(gitEvent, {});
    expect((gitEvent.input as { command: string }).command).toBe("rtk git status");

    const chainEvent = {
      toolName: "bash",
      input: { command: "cd /tmp && rg foo" },
    } as unknown as ToolCallEvent;
    await onToolCall(chainEvent, {});
    expect((chainEvent.input as { command: string }).command).toBe(
      "cd /tmp && rtk rg foo",
    );

    const blockedEvent = {
      toolName: "bash",
      input: { command: "rm -rf /" },
    } as unknown as ToolCallEvent;
    const blockResult = await onToolCall(blockedEvent, {});
    expect(blockResult).toEqual({ block: true, reason: "blocked by policy" });

    const passthroughEvent = {
      toolName: "bash",
      input: { command: "echo hi" },
    } as unknown as ToolCallEvent;
    await onToolCall(passthroughEvent, {});
    expect((passthroughEvent.input as { command: string }).command).toBe("echo hi");

    const alreadyRtk = {
      toolName: "bash",
      input: { command: "rtk ls" },
    } as unknown as ToolCallEvent;
    await onToolCall(alreadyRtk, {});
    expect((alreadyRtk.input as { command: string }).command).toBe("rtk ls");
  });

  it("pipes large grep/find/log outputs and condenses whole-file large code/lockfiles on read", async () => {
    const execMock = vi.fn(async (_bin: string, args: string[]) => {
      if (args[0] === "--version") {
        return { stdout: "rtk 1.2.0\n", stderr: "", code: 0, killed: false };
      }
      if (args[0] === "read" && args.includes("-m") && args.includes("120")) {
        return {
          stdout: "  1\texport function foo() {}",
          stderr: "",
          code: 0,
          killed: false,
        };
      }
      if (args[0] === "read" && args.includes("aggressive")) {
        return {
          stdout: "lockfileVersion: '9.0'\n",
          stderr: "",
          code: 0,
          killed: false,
        };
      }
      return { stdout: "", stderr: "", code: 1, killed: false };
    });
    const { pi, handlers } = createMockPi(execMock);
    const pipeRunner = vi.fn(
      async (): Promise<PipeResult> => ({
        stdout: "compressed output",
        code: 0,
        killed: false,
      }),
    );

    await registerRtkExtension(pi, "rtk", pipeRunner);
    const onToolResult = handlers.get("tool_result")!;
    expect(onToolResult).toBeDefined();

    const bigText = "a.ts:1:match\n".repeat(200);
    const grepRes = await onToolResult(
      {
        toolName: "grep",
        isError: false,
        content: [{ type: "text", text: bigText }],
      } as unknown as ToolResultEvent,
      {},
    );
    expect(pipeRunner).toHaveBeenCalledWith("rtk", "grep", bigText, expect.any(Object));
    expect(grepRes).toEqual({
      content: [{ type: "text", text: "compressed output" }],
    });

    // Small grep output is skipped
    pipeRunner.mockClear();
    const smallRes = await onToolResult(
      {
        toolName: "grep",
        isError: false,
        content: [{ type: "text", text: "short" }],
      } as unknown as ToolResultEvent,
      {},
    );
    expect(pipeRunner).not.toHaveBeenCalled();
    expect(smallRes).toBeUndefined();

    // Large whole-file code read -> deterministic structural outline
    const bigCode = "const x = 1;\n".repeat(400);
    const codeReadRes = await onToolResult(
      {
        toolName: "read",
        isError: false,
        input: { path: "src/big.ts" },
        content: [{ type: "text", text: bigCode }],
      } as unknown as ToolResultEvent,
      { cwd: "/repo" },
    );
    expect(execMock).toHaveBeenCalledWith(
      "rtk",
      ["read", "-m", "120", "-n", "/repo/src/big.ts"],
      expect.any(Object),
    );
    expect(codeReadRes?.content[0].text).toContain("export function foo()");
    expect(codeReadRes?.content[0].text).toContain("401 lines total");

    // Ranged read (with offset/limit) stays verbatim
    execMock.mockClear();
    const rangedReadRes = await onToolResult(
      {
        toolName: "read",
        isError: false,
        input: { path: "src/big.ts", offset: 1, limit: 100 },
        content: [{ type: "text", text: bigCode }],
      } as unknown as ToolResultEvent,
      { cwd: "/repo" },
    );
    expect(execMock).not.toHaveBeenCalled();
    expect(rangedReadRes).toBeUndefined();

    // Large lockfile -> aggressive condensation
    const bigLock = "pkg@1.0.0:\n  resolution: {}\n".repeat(120);
    const lockRes = await onToolResult(
      {
        toolName: "read",
        isError: false,
        input: { path: "pnpm-lock.yaml" },
        content: [{ type: "text", text: bigLock }],
      } as unknown as ToolResultEvent,
      { cwd: "/repo" },
    );
    expect(execMock).toHaveBeenCalledWith(
      "rtk",
      ["read", "-l", "aggressive", "-m", "60", "/repo/pnpm-lock.yaml"],
      expect.any(Object),
    );
    expect(lockRes?.content[0].text).toContain("lockfile condensed");

    // Large .log read -> rtk pipe -f log
    const bigLog = "INFO request ok\n".repeat(200);
    const logRes = await onToolResult(
      {
        toolName: "read",
        isError: false,
        input: { path: "app.log" },
        content: [{ type: "text", text: bigLog }],
      } as unknown as ToolResultEvent,
      { cwd: "/repo" },
    );
    expect(pipeRunner).toHaveBeenCalledWith("rtk", "log", bigLog, expect.any(Object));
    expect(logRes).toEqual({
      content: [{ type: "text", text: "compressed output" }],
    });
  });
});
