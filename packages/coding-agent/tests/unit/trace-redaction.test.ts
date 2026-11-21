import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionEventLog } from "../../src/agui/event-log";
import { SessionRegistry } from "../../src/session/session-registry";
import { TurnRunner } from "../../src/session/turn-runner";

/**
 * Worker trace redaction (bridge-rpc-seam ticket 09).
 *
 * The worker's traces are a diagnostic vocabulary of counts, lengths and paths:
 * they carry no LLM middleware, so nothing upstream redacts a payload that
 * mixes prompt text into an event. `tracing` is mocked with a recording logger
 * — the trace sink of the Test Environment is disabled (`config.test.ts`) and
 * the logger is the only writer to it — so every payload the worker *would*
 * persist is visible here.
 */
const trace = vi.hoisted(() => ({
  events: [] as Array<{ level: string; eventName: string; payload: unknown }>,
}));

vi.mock("tracing", () => {
  const record =
    (level: string) =>
    (eventName: string, payload?: unknown): void => {
      trace.events.push({ level, eventName, payload });
    };
  return {
    isTracingEnabled: () => true,
    acquireTraceSink: async () => null,
    releaseTraceSink: async () => {},
    retainTraceSink: () => async () => {},
    getTraceLogger: () => ({
      debug: record("debug"),
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      startTimer: () => () => {},
    }),
  };
});

type Event = { type: string; [k: string]: unknown };
type Listener = (event: Event) => void;

const USER_MARKER = "USER_CONTENT_MARKER_7f3a";
const SYSTEM_MARKER = "SYSTEM_PROMPT_MARKER_7f3a";
const APPEND_MARKER = "APPENDED_SYSTEM_PROMPT_MARKER_7f3a";
const GATEWAY_URL_MARKER = "https://gateway.internal.invalid:4000";

function createMockPiSession() {
  const listeners = new Set<Listener>();
  const session: any = {
    messages: [],
    isStreaming: false,
    thinkingLevel: "off",
    // Everything below is what the retired `debug.*` events used to leak.
    systemPrompt: `${SYSTEM_MARKER} ${"s".repeat(100)}`,
    model: {
      id: "deepseek-v4.1-flash",
      provider: "model-gateway",
      api: "openai-completions",
      reasoning: true,
      baseUrl: GATEWAY_URL_MARKER,
      compat: { marker: "PROVIDER_COMPAT_MARKER_7f3a" },
    },
    getAvailableThinkingLevels: () => ["off", "high"],
    setThinkingLevel: vi.fn(),
    setModel: vi.fn(async () => {}),
    subscribe: (cb: Listener) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    prompt: vi.fn(async () => {
      for (const listener of listeners) listener({ type: "agent_start" });
    }),
  };
  return { session };
}

function seed(
  registry: SessionRegistry,
  sessionId: string,
  session: any,
  skillPaths: string[],
) {
  registry.set(sessionId, {
    sessionId,
    project: "p",
    runtime: {
      session,
      services: {
        resourceLoader: {
          getSkills: () => ({
            skills: skillPaths.map((filePath, index) => ({
              name: `skill-${index}`,
              description: "d",
              filePath,
              baseDir: "/skills",
            })),
            diagnostics: [],
          }),
          getExtensions: () => ({ extensions: [{}, {}, {}], diagnostics: [] }),
          getAppendSystemPrompt: () => [`${APPEND_MARKER} ${"a".repeat(50)}`],
        },
      },
    } as never,
    eventLog: new SessionEventLog(),
  });
}

function dumpPayloads(): string {
  return trace.events.map((event) => JSON.stringify(event.payload)).join("\n");
}

function payloadOf(eventName: string): Record<string, unknown> {
  const found = trace.events.filter((event) => event.eventName === eventName);
  expect(found).toHaveLength(1);
  return found[0]!.payload as Record<string, unknown>;
}

describe("worker trace redaction", () => {
  let registry: SessionRegistry;
  let runner: TurnRunner;
  let projectsRoot: string;

  beforeEach(() => {
    trace.events.length = 0;
    projectsRoot = mkdtempSync(join(tmpdir(), "trace-redaction-"));
    registry = new SessionRegistry(undefined, { projectsRoot });
    runner = new TurnRunner(registry);
  });

  afterEach(() => {
    rmSync(projectsRoot, { recursive: true, force: true });
  });

  it("never writes prompt, system-prompt, appended-prompt or provider-composition content to the trace sink", async () => {
    const { session } = createMockPiSession();
    const skillPaths = ["/skills/a/SKILL.md", "/skills/b/SKILL.md"];
    seed(registry, "s-redact", session, skillPaths);

    const prompt = `${USER_MARKER} explain the failing test`;
    const stream = await runner.sendPrompt("s-redact", prompt, undefined, "run-redact");
    await new Response(stream).text();

    const sink = dumpPayloads();
    expect(sink).not.toContain(USER_MARKER);
    expect(sink).not.toContain(SYSTEM_MARKER);
    expect(sink).not.toContain(APPEND_MARKER);
    expect(sink).not.toContain("PROVIDER_COMPAT_MARKER_7f3a");
    expect(sink).not.toContain(GATEWAY_URL_MARKER);
    // No `debug.*` vocabulary survives: the structural diagnostics were folded
    // into the turn's stream summary.
    expect(trace.events.filter((event) => event.eventName.startsWith("debug."))).toEqual([]);

    // The surviving structure still travels: lengths, counts, paths, and the
    // model identity (never its composition).
    const summary = payloadOf("session.prompt_stream.summary");
    expect(summary).toMatchObject({
      sessionId: "s-redact",
      systemPromptLengthBefore: session.systemPrompt.length,
      promptLength: prompt.length,
      skillCount: skillPaths.length,
      skillPaths,
      extensionCount: 3,
      modelId: "deepseek-v4.1-flash",
      provider: "model-gateway",
      api: "openai-completions",
      reasoning: true,
      thinkingLevel: "off",
    });
    expect(summary).not.toHaveProperty("promptPreview");
    expect(summary).not.toHaveProperty("systemPromptPreviewBefore");
    expect(summary).not.toHaveProperty("appendSystemPrompt");
    expect(summary).not.toHaveProperty("baseUrl");
    expect(summary).not.toHaveProperty("compat");
  });
});

describe("RPC result summaries", () => {
  it("reduces resolvePrompt to the rendered length, never the rendered prompt", async () => {
    const { summarizeRpcResult } = await import("../../src/transports/http");
    const rendered = `You are reviewing ${USER_MARKER}'s repo`;

    const summary = summarizeRpcResult("resolvePrompt", { text: rendered });

    expect(summary).toEqual({ textLength: rendered.length });
    expect(JSON.stringify(summary)).not.toContain(USER_MARKER);
  });
});
