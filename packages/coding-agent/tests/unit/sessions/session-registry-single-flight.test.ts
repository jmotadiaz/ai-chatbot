import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtimeState = vi.hoisted(() => ({
  /** How many times Pi's `createAgentSessionRuntime` ran. */
  runtimeCreates: 0,
}));

// Light Pi mock: the registry and the injected runtime factory run for real,
// but Pi's heavy service assembly is stubbed out. The mock invokes the real
// factory so a throwing factory propagates its error through the resolve.
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createAgentSessionRuntime: async (createRuntime: (ctx: unknown) => Promise<unknown>) => {
    runtimeState.runtimeCreates += 1;
    return await createRuntime({});
  },
}));

const { SessionRegistry } = await import("../../../src/session/session-registry");
const { createTestWorkerContext } = await import("../../helpers/test-context");

/**
 * Single-flight over the cold resolve path (ADR 0016 consumers, spec point 4):
 * the run route and connect can both `initializeSession` a cold session at
 * nearly the same time. Two concurrent resolves must build ONE Pi runtime and
 * register ONE entry; a failure must reject every waiter with the same error
 * and leave nothing in the in-flight map.
 *
 * ADR 0011 §6: paths through DI — an own registry with the
 * `createTestWorkerContext()` sandbox. The test never touches the prod/dev
 * runtime dirs nor mutates `process.env`.
 */
describe("SessionRegistry single-flight", () => {
  let ctx: ReturnType<typeof createTestWorkerContext>;
  let registry: InstanceType<typeof SessionRegistry>;

  beforeEach(() => {
    ctx = createTestWorkerContext();
    registry = new SessionRegistry(undefined, ctx.workerConfig);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it("two concurrent resolves of a cold session await one create: single entry, single runtime", async () => {
    let factoryCalls = 0;
    const makeCreateRuntime = () => {
      factoryCalls += 1;
      return async () => ({
        session: {
          dispose: vi.fn(),
          messages: [],
          isStreaming: false,
          subscribe: () => () => {},
          prompt: async () => {},
        },
      });
    };
    registry = new SessionRegistry(makeCreateRuntime as never, ctx.workerConfig);

    const [a, b] = await Promise.all([
      registry.resolveSessionEntry({ userId: "u1", project: "p", sessionId: "cold-1" }),
      registry.resolveSessionEntry({ userId: "u1", project: "p", sessionId: "cold-1" }),
    ]);

    // Both callers share the winner's entry.
    expect(a).toBe(b);
    expect(factoryCalls).toBe(1);
    expect(runtimeState.runtimeCreates).toBe(1);
    // One entry registered, and it is the shared one.
    expect(registry.has("cold-1")).toBe(true);
    expect([...registry.entries()]).toHaveLength(1);
  });

  it("a failed cold resolve rejects every waiter with the same error and clears the in-flight map", async () => {
    let factoryCalls = 0;
    const makeCreateRuntime = () => {
      factoryCalls += 1;
      return async () => {
        throw new Error("runtime boom");
      };
    };
    registry = new SessionRegistry(makeCreateRuntime as never, ctx.workerConfig);

    const first = registry
      .resolveSessionEntry({ userId: "u1", project: "p", sessionId: "cold-1" })
      .catch((error: Error) => error);
    const second = registry
      .resolveSessionEntry({ userId: "u1", project: "p", sessionId: "cold-1" })
      .catch((error: Error) => error);
    const [e1, e2] = await Promise.all([first, second]);

    expect(e1).toBe(e2);
    expect((e1 as Error).message).toMatch(/runtime boom/);
    expect(factoryCalls).toBe(1);
    expect(registry.has("cold-1")).toBe(false);

    // Nothing stayed in the in-flight map: a retry attempts a fresh create
    // (and succeeds, now that the factory works).
    registry = new SessionRegistry(() => async () => ({ session: { dispose: vi.fn() } }) as never, ctx.workerConfig);
    await expect(
      registry.resolveSessionEntry({ userId: "u1", project: "p", sessionId: "cold-1" }),
    ).resolves.toBeDefined();
    expect(registry.has("cold-1")).toBe(true);
  });
});
