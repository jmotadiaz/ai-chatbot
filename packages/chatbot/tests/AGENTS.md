# Test Conventions

## Execution profiles

Which tests run where follows the policy in
[ADR 0013](../../../docs/adr/0013-model-gateway-testing-and-social-unit-tests.md)
(unit tests by default; E2E only when a real browser is essential). The chatbot has
one test **category** — unit tests organized by capability under `tests/unit/` —
next to the Playwright E2E suite under `tests/e2e/`. The profiles below change how a
test runs, never where it lives.

| Profile | Command | Selects | Resources needed |
| --- | --- | --- | --- |
| Default (self-contained) | `pnpm --filter chatbot test:unit` (or the root `pnpm test:unit`, which also runs the other packages and the Python suite) | every `tests/unit/**/*.test.{ts,tsx}` minus `INFRA_TESTS` | none: inference is answered by MSW in-process and persistence by in-memory PGlite. Nothing listens on a port; no PostgreSQL container |
| Infrastructure | `pnpm test:infra` (`vitest.infra.config.ts`) | `INFRA_TESTS` = `tests/unit/mocks/**/*.test.ts` | the canonical `:4001` of the Test Environment, self-ensured by the test that binds it. A future test needing external PostgreSQL is selected here too, and then this profile means providing that database first |
| E2E | `pnpm test:e2e` (Playwright) | `tests/e2e` | docker PostgreSQL `:5434/test` (`db:test:start`), dev server `:3001`, Mock Model Gateway `:4001` and worker scenario server `:3017` (both started and stopped by the Playwright `globalSetup`/`globalTeardown`) |
| Full verification | `pnpm verify:full` | lint + type-check + root unit command (all packages, including the Python suite) + infra profile + E2E + coding-agent `build:verify` + chatbot `verify:bundle` | all of the above |

- The selection is a **test-file list**, never an environment variable
  (ADR 0011): `INFRA_TESTS` in `vitest.config.ts` is the single source, and
  `vitest.infra.config.ts` re-includes it on top of the default config.
- A profile changes *execution*, not classification: the tests selected by the
  infra profile stay under `tests/unit/mocks/`, next to the capability they
  cover. No suite is renamed by profile.
- Contract checks and rendered-component tests without a real browser are unit
  tests (ADR 0013): the historical `tests/{component,integration,contract}`
  directories and the `test:component|test:integration|test:contract` scripts are
  retired. `tests/unit/architecture/test-profile-selection.test.ts` is the
  contract that keeps the category list and the profile selection coherent.
- New tests default to the self-contained profile. A test belongs in
  `INFRA_TESTS` only when MSW cannot express the condition in-process (a real
  listening origin, external PostgreSQL); state which resource in the table.
- A full default run leaves nothing listening (`ss -tlnp | grep 4001` is empty).
  MSW tests never start a gateway: the Vitest global HTTP setup that booted
  `:4001` for every run was removed once the features moved to social unit
  tests.
- `build:verify` is the **only** compilation check (`pnpm build:verify` writes
  to isolated `.next/verify`); never `pnpm build` — it overwrites the artifacts
  prod serves.
- `pnpm verify:full` ends with `pnpm --filter chatbot verify:bundle`, which runs
  the isolated `build:verify` first and then requires a fresh, leak-free bundle;
  `verify:fast` reports `NOT INSPECTED` when no verification bundle exists and
  does not count that as a passing inspection. The historical E2E cases were
  reviewed during the migration (tickets 06, 07, 09, 14); retained specs state
  the browser risk they verify where a unit test would omit it.

Guarantees accounting (which test file replaced each removed double or port)
lives in [`docs/model-gateway-testing-migration.md`](../../../docs/model-gateway-testing-migration.md).

## Capability ids (Mock Model Gateway catalog)

Since the Model Gateway (ADR 0010) there is no alias layer: the chat model
ids the e2e suite selects in the picker are the ids of the catalog served by
the **Mock Model Gateway** (`tests/mocks/gateway/`, `:4001`) — the ids ARE the
capabilities.

| Id | Use when the test needs... |
|-------|-------------|---------------------------|
| `basicChat` | Plain text response (it is the `isDefault`) |
| `basicChatAlt` | A second plain text response (hub panels) |
| `canExecuteTools` | Tool execution (webSearch) |
| `canSeeImages` | Multimodal (image + text) |
| `canProduceReasoning` | Thinking/reasoning blocks |
| `alwaysRefuses` | Refusal response (temperature 1) |
| `failsMidStream` | Mid-stream error |
| `slowStream` | Paced multi-chunk text stream (stream resume / disconnect tests) |

### Usage

```ts
// The ids are already semantic — use them directly:
chatPage.header.modelPicker.selectModel("canExecuteTools");
hubPage.header.addModel("canSeeImages");

// When a test needs to assert on the model name (panel titles, tabs), use
// the same id:
const TOOLS_MODEL = "canExecuteTools";
hubPage.getPanel(TOOLS_MODEL);
```

### Where the behaviour lives

The reusable protocol and lifecycle mechanisms (reply builders, rendering, SSE
framing, MSW handlers, HTTP server, recorded requests, explicit errors) live in
the official toolkit
[`packages/model-gateway/js`](../../model-gateway/js/README.md)
(`@ai-chatbot/model-gateway-testing`, ADR 0013). The chatbot harness is a thin
consumer split into three modules under `tests/mocks/gateway/`:

- `catalog.ts` — `TEST_MODELS` (the user-invocable capability ids) and
  `TEST_INTERNAL_MODELS` (the `*-default` Default Model Contracts). It is
  registered once when the mock starts and never mutated per test: the
  application caches the catalog per process (60 s TTL).
- `profiles.ts` — the NAMED execution profiles: one explicit chat reply per
  model id (`chat`), explicit answers for the Decisions questions (`decisions`)
  and the embeddings/rerank/speech operations, plus the fixtures the specs
  assert on (`SLOW_STREAM_*`, `MOCK_IMAGE_PNG_BASE64`). `E2E_PROFILE` is the
  profile `:4001` serves. Responders derive their answer from the request alone
  (history, temperature, prompt), so there are no queues, counters or resets
  between journeys.
- `server.ts` — composition root: binds catalog + profile with
  `createGatewayScenario` and owns the canonical `:4001` lifecycle
  (`ensureMockGateway` / `isMockGatewayAlive` / `stopMockGateway`) used by the
  Playwright global setup/teardown and by the Mock Model Gateway harness test
  (the infra profile). It re-exports the fixtures above, which are what most
  tests import.
- `main.ts` — CLI to run the mock on its own (manual runs, no runner).

`mockGatewayScenario.handlers` is the same scenario through MSW, for in-process
tests that must not require a listening server (`setupServer(...handlers)`); the
consumer owns the MSW lifecycle.

Tool continuations (e.g. `canExecuteTools`) derive their turn from the request
history (`role: "tool"`), never from a first/second-call counter.

### Adding a New Capability

1. Add an entry to `TEST_MODELS` in `tests/mocks/gateway/catalog.ts`
   (`MockCatalogEntry` schema = the Gateway's `GatewayModelEntry`: `isDefault`,
   `temperature`, `supportedFiles`, `reasoning`, `thinkingLevels`, …). Add it to
   `TEST_INTERNAL_MODELS` instead if it is a `*-default` contract the user does
   not pick.
2. Add its answer to the `chat` map of the profile in
   `tests/mocks/gateway/profiles.ts`, composing a toolkit reply builder
   (`textReply`, `toolCallReply`, `pacedTextReply`, …). Both the streaming and
   the JSON rendering come from that one description; no protocol code is
   written here.
3. Use the new id directly from the e2e specs / page objects.

Unsupported ids do not fall through to a generic success: an id missing from the
profile is answered with the toolkit's explicit `422 unsupported_model`, so a
missing profile is visible in the run.

Internal operations use the same map. Compaction's `reasoning-default` /
`vision-default` are plain entries; `fast-default` serves four operations (chat
title, memory query decomposition, memory fact extraction, URL intent
classification), and that responder discriminates on the operation's system
prompt. A `fast-default` operation the profile does not know is an explicit
`422`, never a guessed JSON body.

### Adding a Decisions answer (Chat Mode Routing)

The profile declares the criterion each Decisions question is answered with.
Every Environment runs the production Chat Mode Router, so this entry is what
makes the Auto journeys deterministic:

```ts
// tests/mocks/gateway/profiles.ts
decisions: {
  // `mode` is CHAT_MODE_ROUTING_QUESTION_KEY; `ctx7` is the routing question's
  // first criterion and resolves to the `context7` Chat Mode.
  mode: "ctx7",
}
```

The toolkit only renders the answer (`decisionsResponse(request, { choices,
answerFields })`); the consumer owns it. A test builds it with `answerDecision`,
`answerDecisionWith` or `answerDecisionRaw` (`tests/helpers/gateway-decisions.ts`)
for a healthy answer, an answer with overlaid fields (the toolkit's
`answerFields`), and the malformed payloads a healthy profile never sends. An
undeclared question, a criterion the question does not offer, or answer fields
for a question the request does not ask, is an explicit error. A journey that
must route elsewhere declares that criterion (or a function of the request's
`state`, for routing derived from the message) — never a global switch: the same
`:4001` mock serves every journey and its catalog/profile are not reconfigured
mid-run.

### Social unit tests at the Gateway seam

Feature tests do not inject AI ports or fakes. They install one gateway scenario
per test with the consumer helper
`tests/helpers/gateway-harness.ts` (`setupGatewayHarness().use({ chat, embeddings,
rerank, decisions })`), exercise the feature through its public interface and
audit `scenario.requests` for the contracts, parameters and inputs that matter:

```ts
const gateway = setupGatewayHarness();

it("uses the text contract", async () => {
  const scenario = await gateway.use({ chat: () => textReply("summary") });
  await theFeatureUnderTest();
  expect(scenario.requests.at(0)?.body).toMatchObject({ model: "reasoning-default" });
});
```

The harness owns only the MSW lifecycle (`onUnhandledRequest: "error"`) and the
catalog warm-up the kit needs before resolving models synchronously; the catalog
and every responder stay consumer-owned. Its `server` is exposed for the one
condition a scenario cannot express — a responder is synchronous, so a response
slower than a feature's timeout needs an ad-hoc MSW handler. Persisted state uses `setupTestDb()` (PGlite
in memory), so these tests need neither a PostgreSQL container nor a gateway
listening on `:4001`.

### Social unit tests at the worker seam

The same shape covers the BFF→worker boundary. `tests/helpers/worker-harness.ts`
(`setupWorkerHarness(server?)`) installs one worker scenario per test — the
provider-owned toolkit `coding-agent/testing`, exported by the package that owns
the `/rpc` protocol — then the test exercises the route or action through its
public interface and audits `scenario.calls`:

```ts
const worker = setupWorkerHarness();

it("forwards the level the prompt carries", async () => {
  const scenario = worker.use({
    responders: { sendPrompt: () => rpcStream(loggedFrames([...])) },
  });
  await POST(request);
  expect(scenario.calls.find((c) => c.method === "sendPrompt")?.params).toMatchObject({
    thinkingLevel: "low",
  });
});
```

The BFF route, the `WorkerClient` and the AG-UI relay all run for real; only the
worker's answer is double. Never `vi.mock("coding-agent/client")`: a module mock
replaces the client the seam is being tested through, so a framing defect in it
(missing status, inverted `id`, a pre-stream failure rendered as a `200` stream)
stays invisible. Error framing is asserted against the worker's own statuses
(`coding-agent/protocol`'s `rpcErrorHttpStatus`), which the toolkit applies.

- A test that needs both seams passes the gateway harness's server:
  `setupWorkerHarness(gateway.server)`. One `setupServer` per file; two would
  shadow each other.
- `worker.server.use(http.post("*/rpc", () => HttpResponse.error()))` is the
  escape hatch for a transport failure, which no scenario can express.
- Detached turns (`startInitialRun` cancels the run stream) are asserted with
  `createCancelTracker()` + `rpcStream(frames, { onCancel: tracker.onCancel })`.

### E2E worker scenarios (standalone server)

E2E journeys cannot use MSW: the chatbot is a separate process from the test
runner, so the worker has to be a real origin. `tests/mocks/worker/` is the
same scenario, served over HTTP:

- `profile.ts` — the consumer-owned responders (`e2eWorkerResponders()`) and the
  fixtures the specs assert on (`HELLO_TEXT`, `ARTIFACT_NAME`,
  `LIST_FILES_TOOL_CALLS`, `LONG_TASK_*`, `RESTART_RECOVERY_TEXT`,
  `MESSAGE_EDIT_REJECTED`). Answers derive from the request alone; the only
  state is per session id (project, log epoch, message list, whether a turn is
  still running), never a queue or a per-test reset.
- `server.ts` — composition root: binds the profile with `createWorkerScenario`
  and owns the canonical `:3017` lifecycle (`ensureWorkerScenarioServer` /
  `isWorkerScenarioServerAlive` / `stopWorkerScenarioServer`) used by the
  Playwright global setup/teardown. It re-exports the fixtures above, which is
  what the specs import.
- `main.ts` — CLI to run the worker on its own (manual runs, no runner).

The server is `coding-agent/testing/server` — the provider-owned toolkit, not a
chatbot route. `createWorkerScenario(...).dispatch` is the same dispatcher the
MSW adapter (`.handlers`) and the unit harness use, so a scenario written for a
unit test can be served to a browser unchanged.

To add a journey, add a responder branch to `profile.ts` and assert its outputs
in `tests/e2e/agent-code/`; never add a scenario-specific behaviour to the
chatbot's own code. Keep the browser-facing fixtures exported: the spec must
assert on the same constant the responder answers with, so renaming the copy
fails the test instead of silently passing.
