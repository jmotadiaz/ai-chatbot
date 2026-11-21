import { afterAll, afterEach, beforeAll } from "vitest";
import { setupServer, type SetupServerApi } from "msw/node";
import { createWorkerHandlers, createWorkerScenario } from "coding-agent/testing";
import type { WorkerScenario, WorkerScenarioConfig } from "coding-agent/testing";

/**
 * Social unit test harness at the Worker's HTTP seam (ADR 0016 §Scenario
 * ownership).
 *
 * A test installs ONE worker scenario per test with `use()`, exercises the
 * feature through its public interface, and audits what left the process
 * through that scenario's `calls`/`requests`. The double answers from OUTSIDE
 * the Chatbot: `WorkerClient`, the BFF route and the relay all run for real,
 * and MSW intercepts the `POST <worker>/rpc` the composition root issues. No
 * worker listens on a port.
 *
 * The scenario catalogue and the wire framing are provider-owned
 * (`coding-agent/testing`, `coding-agent/protocol`); this file owns only the MSW
 * lifecycle and the one condition the toolkit deliberately cannot express.
 */
export interface WorkerHarness {
  /**
   * Installs a fresh scenario (own responders and recorded requests) for the
   * current test. Returns it so the test can audit `calls`/`requests`.
   */
  use(config?: WorkerScenarioConfig): WorkerScenario;
  /**
   * The MSW server this harness answers through, for the stubs a scenario
   * cannot express: a transport failure (`HttpResponse.error()`) and a response
   * body the test wants to observe being cancelled. Handlers installed with
   * `server.use(...)` take precedence over the scenario's and `afterEach` drops
   * them with it, so `onUnhandledRequest: "error"` still applies to every
   * request of the test. Behavioural worker responses still go through `use()`.
   */
  server: SetupServerApi;
}

/**
 * One `setupServer` per test file: pass the server a sibling harness already
 * owns (`setupWorkerHarness(gateway.server)`). Two `setupServer` instances in
 * one file would shadow each other's handlers, and an unhandled request would
 * fail in the outermost one instead of reaching the inner one.
 */
export function setupWorkerHarness(shared?: SetupServerApi): WorkerHarness {
  const server = shared ?? setupServer();

  // msw/node clones every mocked response for its event emitter, and cloning
  // tees the body. A consumer that closes the ndjson stream without reading it
  // (`startInitialRun` detaches the turn with `stream.cancel()`) would then wait
  // forever for a branch nobody consumes. Cancelling the clone's branch
  // releases the tee; the consumer's own branch keeps receiving every frame.
  server.events.on("response:mocked", ({ response }) => {
    void response.body?.cancel().catch(() => {});
  });

  if (!shared) {
    beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
    afterEach(() => server.resetHandlers());
    afterAll(() => server.close());
  }

  return {
    server,
    use(config: WorkerScenarioConfig = {}) {
      const scenario = createWorkerScenario(config);
      server.use(...createWorkerHandlers(scenario.handle));
      return scenario;
    },
  };
}
