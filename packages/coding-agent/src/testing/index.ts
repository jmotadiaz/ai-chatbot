/**
 * The Worker testing toolkit (`coding-agent/testing`).
 *
 * Declares the seam's protocol scenarios once — as data, against
 * `coding-agent/protocol` — and renders them into whatever a test needs:
 *
 * - `createWorkerScenario()`: a per-instance double with one responder per RPC
 *   method, its own recorded requests and no global state. Consumers register it
 *   per test and audit `calls`/`requests` afterwards.
 * - `WORKER_SCENARIOS`: the named protocol-contract fixtures (`happy run with
 *   tools`, `queue conflict → 409`, `epoch mismatch`, `session not found`,
 *   `message-edit rejected`). The provider's conformance suite realizes each one
 *   against the real `startHttpTransport` + real `WorkerClient`.
 * - `createWorkerHandlers(dispatch)`: the MSW adapter (the only module that
 *   imports `msw`), so a consumer intercepts the seam at its HTTP border while
 *   its own client, route and relay run for real.
 *
 * This entry NEVER imports `node:http`: the standalone scenario server lives in
 * a separate module (ticket 07) so jsdom-based consumers can import the toolkit.
 * The toolkit starts no interception and registers no test-runner hooks: the
 * consumer owns `setupServer(createWorkerHandlers(scenario.handle))` (listen,
 * reset, close).
 *
 * Types stop structural drift; they cannot stop behavioural drift. This toolkit
 * plus the provider's conformance suite (ADR 0016 §Scenario ownership) are what
 * cover the second half.
 */

export type {
  LoggedStreamEvent,
  ParsedWorkerRequest,
  WorkerHeaders,
  WorkerRpcCall,
  WorkerScenarioDispatch,
  WorkerScenarioReply,
  WorkerScenarioRequest,
  WorkerScenarioResponder,
  WorkerScenarioResult,
  WorkerStreamFrame,
} from "./types";

export {
  FIXTURE_EPOCH,
  JSON_CONTENT_TYPE,
  NDJSON_CONTENT_TYPE,
  RPC_PATH,
  createCancelTracker,
  expectedHttpStatus,
  framesText,
  happyRunWithToolsEvents,
  happyRunWithToolsFrames,
  jsonHeaders,
  loggedFrames,
  ndjsonHeaders,
  renderReply,
  replayFrames,
  rpcErrorReply,
  rpcResult,
  rpcStream,
} from "./fixtures";
export type { CancelTracker, FrameOptions } from "./fixtures";

export {
  DEFAULT_MODELS,
  DEFAULT_MODEL,
  DEFAULT_PROMPTS,
  DEFAULT_SESSION_ID,
  DEFAULT_SKILLS,
  DEFAULT_SNAPSHOT,
  DEFAULT_THINKING,
  WORKER_SCENARIOS,
  WORKER_SCENARIO_NAMES,
  createWorkerScenario,
  createWorkerScenarioFromFixture,
  defaultWorkerResponders,
  workerScenarioFixture,
} from "./scenario";
export type {
  WorkerScenario,
  WorkerScenarioConfig,
  WorkerScenarioFixture,
  WorkerScenarioName,
} from "./scenario";

export { createWorkerHandlers, renderMswResponse } from "./msw";
