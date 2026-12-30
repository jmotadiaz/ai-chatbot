# Agent Instructions — coding-agent

HTTP worker that wraps `@earendil-works/pi-coding-agent`. Manages coding agent sessions, translates Pi events into AG-UI protocol events, and exposes an `/rpc` endpoint.

> ⛔ The prod worker (`:3015`) is LIVE under pm2: root's approval-first guardrails
> apply — see "Production is LIVE" in `AGENTS.md` before any command that touches
> pm2/prod. To check compilation, **always use `build:verify`**
> (`pnpm --filter coding-agent build:verify` → `dist/verify` + `.pi-verify`);
> **never `build`** — it overwrites prod's `dist`/`.pi-prod` under pm2.

## One boot-time workspace (ADR 0017)

Worker state belongs to a single `CodingAgentWorkspace` instance, created once by
the composition root (`startHttpTransport`) through
`createCodingAgentWorkspace(config)` in `src/workspace/`. Its resolved
`WorkerRuntimeConfig` is frozen; it owns the Gateway catalog (cold-start sync on
first use and a refresh on every models read, ADR 0010), the shared
`ModelRuntime`, the private session registry with its `TurnRunner`/`SessionQueries`,
and `runSubagent` with its helpers. The RPC table is bound to that instance —
same method names and payloads, only the internal destination changed. There is
no process-wide config override bus and no test reset hook: config travels
explicitly downstream, and tests build their own workspace and inject it into
`startHttpTransport({ workspace })`. A scoped `no-restricted-syntax` rule in the
root `eslint.config.mjs` forbids `new CodingAgentWorkspace` in `src/` outside the
factory file; `tests/**` is outside the rule.

## Message identity, transcript projection and Turn files (ADR 0019)

The Pi JSONL tree is treated as an append-only message database whose rows carry
Worker-minted immutable primary keys (`message.messageId: string`):

- **Persistence gate (`src/session/message-identity.ts`):** all production
  `SessionManager` instances go through `createSessionManager()` /
  `openSessionManager()`, which call `attachMessageIdentityGate()`. On `open()`,
  the gate seeds a per-session `Set<string>` via `readPersistedMessageId(entry)`
  (`messageId ?? clientMessageId ?? entry.id`, tolerating legacy duplicate
  `clientMessageId`s on disk). On `appendMessage()`, it enforces `NOT NULL`
  (assigning `crypto.randomUUID()` when missing, logging
  `session.message_id_missing_at_persist` only for core roles
  `user`/`assistant`/`toolResult` and stamping `system`/`bashExecution`/custom
  roles silently) and fail-fast `UNIQUE` (`session.duplicate_message_id_at_persist`
  + `throw` before touching memory or JSONL).
- **Per-session coordinator (`SessionMessageIdentity`):** created 1:1 with each
  gated `SessionManager` via a private `WeakMap` (`getSessionMessageIdentity()`,
  no process-global state). Shared by `<inline:message-identity>`,
  `TurnCollector`, and `PiToAguiTranslator` (`TranslatorContext.identity` /
  `MessageIdentityPort`). `TurnCollector.stop()` calls `identity.resetTurn()` so
  failed/aborted Turns never leak in-flight ids.
- **Unconditional identity extension (`src/extensions/message-identity/index.ts`):**
  registered as `<inline:message-identity>` unconditionally inside
  `makeCreateRuntime()` (`src/runtime/runtime-factory.ts`) — separate from the
  named factories in `src/workspace/extension-factories.ts` — so parent
  sessions, disk reloads, Subagents, and standalone `SessionRegistry` tests all
  stamp `messageId` in `message_start`/`message_end` before `session.subscribe`
  and `appendMessage()`.
- **Single-pass active-branch projection (`src/agui/branch-transcript-projector.ts`):**
  sole owner of `sessionManager.getBranch()` reads (root → leaf order).
  `projectBranchTranscript()` walks the active branch once to produce AG-UI
  `messages`, `userEntriesById`, and `turnFiles`; `findUserEntryById()`,
  `countBranchMessages()`, and `findSubagentSessionIdInBranch()` share the same
  module. Reading ids is pure (`readPersistedMessageId(entry)`) — no `IdDeduper`
  and no timestamp/`toolCallId` derivation (`src/agui/message-ids.ts` retains
  only `reasoningMessageId(assistantId)` for the 1:1 `${assistantId}-reason`
  thinking projection). `AguiEvent` (`src/agui/agui-event.ts`) is strictly
  `KnownAguiEvent`.
- **Pure prompt assembly (`src/session/prompt-assembler.ts`):**
  `PromptAssembler`, `expandLeadingSkillCommands()`, and `prepareClientPrompt()`
  own `/skill:` expansion and attachment inlining with an injectable
  `readSkillFile` reader for disk-free unit testing.
- **Deferred finalization, one-way latch, and persisted `turn-files`
  (`src/session/turn-collector.ts`):** `TurnCollector` defers finalization until
  `runtime.session.prompt()` settles (safe across Pi `1.10.0`'s
  `_handlePostAgentRun()` overflow-compaction retries), verifies the
  live↔persisted `messageId` post-condition on Turn close, and uses
  `createTurnFinalizer()` as a true one-way latch (`finalizeStarted` is never
  reset on `catch`). When a Turn has changed files and a renderable `assistant`
  message produced in the current Turn, it persists
  `sessionManager.appendCustomEntry("turn_files", { runId, assistantMessageId, files })`
  and emits `FILES_CHANGED_EVENT` with the same `assistantMessageId`.
  `SessionSnapshot.turnFiles` exposes active-branch `turn-files` to the Chatbot
  (replacing `localStorage`).

## Environments and scripts

Configuration does NOT use `.env.*` files or environment-variable selectors (ADR
0011): `packages/config` exposes TS bundles typed per Environment and the active
Environment travels through `--env=prod|dev|test` in `process.argv` (`initConfig()`
in the runners). See "config — Typed per-Environment configuration" in the root
`AGENTS.md`.

- **Dev** (`pnpm dev` → `--env=dev`: `3000`+`3016`, `.pi-dev`): `pnpm --filter coding-agent dev` → `tsx` directly; **safe stop: `pnpm --filter coding-agent stop:dev` (lsof -ti:3016 | xargs -r kill) or `pnpm stop:dev` at the root (3000+3016). Never `pkill -f tsx` — `dev` and `prod` share `tsx src/transports/http.ts` and you would kill prod's `3015`.**
- **Prod** (`pnpm preview` → `--env=prod`: `8085`+`3015`, `.pi-prod`): 1 pm2 app → `pnpm preview`, which runs `ALLOW_PROD_BUILD=1 build` for both packages and starts `next start` + `node --import tsx dist/transports/http.js` (worker already **compiled**, not `tsx` directly). `build` is operator/CI only (`ALLOW_PROD_BUILD=1` or `--allow-prod-build`).
- **Test** (`--env=test` → `3001` stub + `5434`, `.pi-test`): `pnpm --filter chatbot test:e2e` + `pnpm stop:test` (kills `3001`).
- **Verification without touching prod**: the agent runs `build:verify` (writes to `dist/verify` + `.pi-verify/models.json` — it never touches prod runtime state).

## DI and test isolation

- Mutating `process.env.CODING_AGENT_*` / `process.env.MODEL_GATEWAY_*` in
  `tests/**` is forbidden: config is injected as a parameter (`GatewayRuntimeConfig` /
  `WorkerRuntimeConfig` in `src/runtime/runtime-config.ts`). The composition root
  (`src/transports/http.ts`) resolves the Environment defaults through
  `createCodingAgentWorkspace()` and freezes them into the workspace (ADR 0017).
- Use `createTestWorkerContext()` (`tests/helpers/test-context.ts`): it creates a
  `mkdtempSync` sandbox with `projectsRoot`, `sessionsDir`, `modelsJsonPath`, `authJsonPath`,
  `agentDir`, `piPackagesDir`, `artifactsDir`, and `cleanup()` for `afterEach`.
- A test NEVER writes to `.pi-prod` or `.pi-dev`. Contract:
  `tests/unit/architecture/no-process-env-mutations.test.ts`.
- The Model Gateway seam is substituted with the official toolkit
  (`@ai-chatbot/model-gateway-testing`, ADR 0013), never by stubbing
  `globalThis.fetch`:
  - `tests/helpers/gateway-harness.ts` (`setupWorkerGatewayHarness()`) installs
    one scenario per test through MSW: the worker's real catalog `fetch` runs and
    is answered in-process, so the suite needs **no listening gateway**.
  - Catalog entries/ids stay in the Worker (`GatewayModelEntry[]` passed as
    `catalog.public`). A test that needs the Gateway to publish, drop or lose a
    model opens a new phase with `gateway.use({...})` — a fresh scenario whose
    `requests` are that phase's audits. `gateway.failTransport()` expresses an
    unreachable Gateway (fetch rejects, as with `ECONNREFUSED`).
  - Tests whose subject IS the transport (catalog URL/origin, bearer header,
    real `ECONNREFUSED`) use the toolkit's HTTP server
    (`@ai-chatbot/model-gateway-testing/server`, ephemeral port, closed by the
    test): MSW answers every origin, so only a real origin proves which URL the
    worker targeted.
  - Keep the doubles of genuinely different dependencies: the Pi SDK mock,
    `tracing`, the filesystem sandbox (`createTestWorkerContext()`) and the
    worker's own HTTP transport. The Chatbot E2E suite is different: since ticket
    07 of `.scratch/bridge-rpc-seam/` it has no Worker stub inside the app, it
    runs this toolkit's standalone server on `:3017` (see below).
### Bridge RPC seam (`coding-agent/testing`)

The `POST /rpc` contract between the Chatbot's BFF and this worker has one
provider-owned toolkit, `src/testing/` (exported as the `coding-agent/testing`
subpath), mirroring `@ai-chatbot/model-gateway-testing`:

- **Scenarios are data, not transports.** `createWorkerScenario()` collects one
  responder per RPC method and records what arrived (`calls`, `requests`);
  `WORKER_SCENARIOS` holds the named contract fixtures (happy run with tools,
  queue conflict → `409`, epoch mismatch → `409`, session not found → `404`,
  Message Edit rejected → `409`). Each answer is a `WorkerScenarioReply`
  (`rpcResult`/`rpcErrorReply`/`rpcStream`) and is rendered by `renderReply`.
  The error status always comes from `rpcErrorHttpStatus`, never from the
  scenario, so a fixture cannot disagree with the transport about a code.
- **Only `src/testing/msw.ts` imports `msw`.** Consumers own
  `setupServer(...)` lifecycle and install a scenario with
  `server.use(...createWorkerHandlers(scenario.handle))`; the handlers are scoped
  to `POST */rpc`,
  so the Gateway's `/v1/*` is never captured. `renderMswResponse` is the escape
  hatch for what a scenario deliberately cannot express (a transport failure).
  The entry never imports `node:*`.
- **The same scenario over a real origin is `src/testing/server.ts`**, exported
  as `coding-agent/testing/server` (the only file that imports `node:http`).
  `startWorkerScenarioServer(dispatch, { port?, host? })` binds one route,
  `POST /rpc`, and answers it with the dispatcher `createWorkerScenario(...)`
  produces — the same one the MSW adapter wraps — so a scenario written for a
  unit test can be served to a browser unchanged. It defaults to an ephemeral
  port on `127.0.0.1` (the caller owns the canonical one: the Chatbot's E2E
  suite uses `:3017`). Streaming replies keep their `delayMs` pacing frame by
  frame, a client disconnect calls the reply's `onCancel`, and `close()`
  interrupts a paced stream and closes the socket.
- **Protocol conformance is proven here**, in
  `tests/unit/conformance/rpc-conformance.test.ts`: per scenario, the REAL
  `startHttpTransport` on an ephemeral port answers the REAL `WorkerClient` over
  a real socket. Scenarios are produced by putting the runtime in the state that
  causes them (armed queue, stale cursor epoch, running turn) — never by calling
  `handleRpc` directly, which would bypass the status line the defects lived in.
  When you add an RPC or an error code, extend the fixtures: the conformance
  table is exhaustive over `WORKER_SCENARIO_NAMES` and will not compile without
  a realization for the new scenario.
- **The Chatbot consumes it** through `tests/helpers/worker-harness.ts`
  (`setupWorkerHarness(server?)`), which replaces the old
  `vi.mock("coding-agent/client")` doubles: the BFF route, `WorkerClient` and
  the AG-UI relay all run for real, and the double answers from outside the
  package. Pass the Gateway harness's `server` when a test needs both seams.
  When a test must observe the consumer closing a stream without reading it
  (a detached turn), pass `rpcStream(frames, { onCancel: tracker.onCancel })`
  with a `createCancelTracker()`.

- Worker tests all belong to the **self-contained default profile**
  (`pnpm --filter coding-agent test:unit`, part of the root `pnpm test:unit`):
  one unit category under `tests/unit/`, no external PostgreSQL and no canonical
  port. The toolkit servers a transport test starts listen on an ephemeral port
  (`0`) and are closed by the test that opened them. The provisioning-based
  profile (`pnpm test:infra`) selects only chatbot tests today; see
  [`packages/chatbot/tests/AGENTS.md`](../chatbot/tests/AGENTS.md#execution-profiles)
  for the profiles and [`docs/model-gateway-testing-migration.md`](../../docs/model-gateway-testing-migration.md)
  for the accounting of the doubles replaced in ticket 10.

## Key Files

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Internal type definitions shared by the worker's own modules (imported relatively; **not** a public entry point) |
| `src/workspace/coding-agent-workspace.ts` | Boot-time instance: frozen config, catalog, ModelRuntime, private session registry, RPC handlers and Subagent dispatch (ADR 0017) |
| `src/workspace/create-coding-agent-workspace.ts` | The only place that constructs the workspace |
| `src/workspace/extension-factories.ts` | Named in-process factories for the six first-party extensions (`artifacts`, `codegraph`, `commit-attribution`, `comment-threads`, `rtk`, `subagent`); `selectExtensionFactories()` excludes `subagent` and `comment-threads` in Subagents (ADR 0017, ticket 02) |
| `src/extensions/` | Implementations of the first-party extensions (`artifacts`, `codegraph`, `commit-attribution`, `comment-threads`, `rtk`, `subagent`, plus `message-identity`); `extensions/` holds compatibility re-export entrypoints for the five workspace-capturing extensions (`comment-threads` has none) |
| `src/extensions/message-identity/index.ts` | First-party `<inline:message-identity>` extension registered unconditionally in `makeCreateRuntime()` (`src/runtime/runtime-factory.ts`) to stamp persistent `messageId`s (ADR 0019) |
| `src/extensions/comment-threads/index.ts` | First-party `<inline:comment-threads>` extension: `reply_to_comment({ threadId, text })` tool + active-Turn comment instructions; excluded in Subagents (ADR 0022) |
| `src/session/message-identity.ts` | `createSessionManager()` / `openSessionManager()`, `attachMessageIdentityGate()` (`NOT NULL` + fail-fast `UNIQUE`), per-session `SessionMessageIdentity` (`WeakMap`), and `readPersistedMessageId()` (ADR 0019) |
| `src/session/prompt-assembler.ts` | Pure `PromptAssembler` (`/skill:` expansion + attachment inlining with injectable `readSkillFile`) |
| `src/session/turn-runner.ts` | Turn orchestration: prompt runs, Message Edit rewind (`findUserEntryById` + native Pi `1.10.0` `navigateTree`), queued `followUp`/`steer` (`QueuedInputDisposition`), live/reconnect streaming, cancel |
| `src/session/turn-collector.ts` | One per-turn collector for parent Turns and Subagent runs: Pi events → AG-UI → event log, deferred finalization with `createTurnFinalizer()` one-way latch, live↔persisted identity post-condition, `custom("turn_files")` persistence, and the `coding_agent_comment_threads_turn_started` CUSTOM event |
| `src/session/comment-threads.ts` | Comment validation/minting (`planComments`), prompt XML composition, and persisted-input/reply/resolution projection helpers (ADR 0022) |
| `src/session/session-queries.ts` | Session snapshot/read queries (`commentThreads`, `activeTurnThreadIds`, pending queues, turn files) and `setCommentThreadResolved` (`404` missing session/thread, `409` while running) |
| `src/agui/branch-transcript-projector.ts` | Single-pass active-branch (`getBranch()`, root → leaf) projector: AG-UI `messages`, `userEntriesById`, `turnFiles`, `commentThreads`, plus `findUserEntryById()`, `countBranchMessages()`, and `findSubagentSessionIdInBranch()` (ADR 0019) |
| `src/agui/pi-to-agui-translator.ts` | Pi events → AG-UI protocol events, reading ids from `TranslatorContext.identity` (`MessageIdentityPort`) without timestamp/deduper derivation |
| `src/agui/event-log.ts` | In-memory event log with pub/sub; `replayAfter(cursor)` is the reconnect seam (prelude + compaction) |
| `src/agui/replay-compaction.ts` | Merges consecutive streaming deltas (chunks/args) before reconnect replay |
| `src/transports/http.ts` | HTTP server with the `/rpc` POST endpoint (the only route) |
| `src/artifacts/artifacts.ts` | Publishing HTML artifacts to `<root>/<project>/<name>/index.html` and the Chatbot view path |
| `src/runtime/pi-packages.ts` | External Pi package extension paths + skills discovery |
| `skills/` | Standalone built-in skills (`<skill>/SKILL.md`) without TypeScript entrypoints |
| `extensions/commit-attribution/` | First-party extension: injects model-specific Co-Authored-By attribution into the system prompt |
| `extensions/subagent/` | First-party `subagent` tool (thin shell over the injected `CodingAgentWorkspace.runSubagent`) |
| `extensions/artifacts/` | First-party `publish_artifact({ path, name })` tool + `/artifacts` command |
| `extensions/codegraph/` | First-party CodeGraph MCP-mirror extension (`codegraph_explore` + `SERVER_INSTRUCTIONS`), active only when `.codegraph/` exists |
| `extensions/rtk/` | First-party RTK extension: `tool_call` (`bash` -> `rtk rewrite`) + `tool_result` (lockfile `read` -> `rtk read`; `grep`/`find` -> `rtk pipe` when active) |
| `scripts/install-packages.ts` | Clones/updates third-party Pi packages if defined |

The `extensions/<name>/` rows above are compatibility re-exports for the five
workspace-capturing extensions (`comment-threads` has no re-export); all
first-party implementations live in `src/extensions/`, with all six named
factories in `src/workspace/extension-factories.ts` and
`<inline:message-identity>` registered unconditionally in
`src/runtime/runtime-factory.ts`.

## Public surface (`package.json` `exports`)

The package publishes **only** the subpaths something outside it imports. Since the
collapse of ticket 08 (`.scratch/bridge-rpc-seam/`, 42 → 7 entries) the whole surface is:

| Subpath | Consumer |
| --- | --- |
| `coding-agent/client` | Chatbot BFF routes, hooks and components (the official `WorkerClient`) |
| `coding-agent/protocol` | Chatbot BFF routes and the client — the wire contract (ADR 0016) |
| `coding-agent/agui/event` | Chatbot AG-UI relay, hooks and queue helpers |
| `coding-agent/agui/pi-to-agui-translator` | Chatbot translator re-export (+ its parity test) |
| `coding-agent/artifacts` | Chatbot artifact route (`isSafeSegment`) |
| `coding-agent/runtime/attached-files` | Chatbot run-request messages (`extractUserContentParts`) |
| `coding-agent/testing` | Chatbot tests: the worker's scenario toolkit (ADR 0016 §1, ADR 0013) |
| `coding-agent/testing/server` | Chatbot E2E: the same scenarios as a standalone HTTP worker on `:3017` (the transport that needs `node:http`) |

There is **no package root export** and no `main`/`types`: `import "coding-agent"` does
not resolve, and every module is reachable under exactly one name (the 15 duplicate
`./x` ↔ `./x/x` pairs are gone). Everything inside the package uses **relative** imports.

Two rules keep it that way, both enforced by
[`tests/unit/architecture/public-surface.test.ts`](tests/unit/architecture/public-surface.test.ts):

1. **Adding a public subpath is a deliberate act.** The suite pins the exact surface, so a
   removal that forgets a consumer fails there — wherever the consumer lives, because the
   test scans the whole workspace.
2. **Nothing imports the package by subpath from inside it.** `tsc` sees only what
   `src` imports (the first-party extensions are now imported relatively from the
   in-process factories); external Pi package extensions still load through **jiti**,
   which resolves filesystem paths and never consults `exports` — the root ESLint
   config has no import-resolution rule either. The test is the only mechanism covering
   `extensions/`, `tests/` and `scripts/`, which is why it exists instead of "TypeScript
   already prevents this".

TypeScript covers the other direction on its own: the Chatbot resolves `exports`
(`moduleResolution: "bundler"`), so a removed subpath fails `pnpm type:check` there.

## Model Catalog (runtime)

The worker's model catalog is synchronised against the Model Gateway (ADR 0010):
`src/runtime/gateway-catalog.ts` issues `GET /v1/models/catalog` and rewrites the
Environment's `models.json`/`auth.json`; the `GatewayCatalog` snapshot and the
shared `ModelRuntime` (`src/runtime/model-runtime.ts`) are owned by the
`CodingAgentWorkspace` instance (ADR 0017). `getAvailableModels()` refreshes the
catalog on **every** read (in-flight deduplication), so a model added in the
Gateway shows up in the code-chat picker without restarting the worker. If the
Gateway goes down during a refresh, the last good catalog is kept (warning in the
log). An unknown `modelId` never
fails silently: session creation (`initializeSession`) returns an RPC error and
the turn fails out of band with `RUN_ERROR`, both carrying the `modelId` in the
message.

## Built-in Skills (`skills/`)

Standalone Agent Skills live under `skills/<name>/SKILL.md` (e.g. `skills/writing-prompties/`, `skills/mobile-first-artifacts/`, `skills/prototype/`). They require no TypeScript runtime hooks and are discovered automatically via `getBuiltinSkillPaths()` in `src/runtime/pi-packages.ts` passed to `additionalSkillPaths`.

## First-Party Extensions

First-party extensions are implemented in `src/extensions/<name>/index.ts` and
loaded as **named `extensionFactories`** (Pi's `InlineExtension` form) inside the
worker's own module graph — no jiti second universe, no `globalThis` bridge, and
no config overrides:

- **Five workspace-capturing extensions** (`<inline:artifacts>`,
  `<inline:codegraph>`, `<inline:commit-attribution>`, `<inline:rtk>`,
  `<inline:subagent>`): built once at boot around `CodingAgentWorkspace` in
  `src/workspace/extension-factories.ts` (ADR 0017, ticket 02), receiving paths,
  the synced catalog, and `runSubagent` by closure injection. Their
  `extensions/<name>/index.ts` files are compatibility re-exports for direct
  callers, never handed to jiti.
- **Comment Threads extension** (`<inline:comment-threads>`,
  `src/extensions/comment-threads/index.ts`, ADR 0022): registers the
  `reply_to_comment` tool and turn-scoped instructions; needs no workspace
  capture but is built by `createExtensionFactories()` and excluded from
  Subagents by `selectExtensionFactories()`.
- **Unconditional runtime extension** (`<inline:message-identity>`,
  `src/extensions/message-identity/index.ts`, ADR 0019): needs no workspace
  capture — it resolves `getSessionMessageIdentity(ctx.sessionManager)` per hook
  — and is registered **unconditionally in `makeCreateRuntime()`**
  (`src/runtime/runtime-factory.ts`) so parent sessions, disk reloads, Subagents,
  and standalone `SessionRegistry` tests all stamp persistent `messageId`s.

Keeping all implementations under `src` preserves the compiled worker entrypoint
`dist/transports/http.js`. External Pi packages deliberately keep
`resourceLoaderOptions.additionalExtensionPaths` (jiti). `pi install` is not used
because it modifies machine-wide Pi settings.

`selectExtensionFactories()` assembles the per-session factory subset because
the SDK builds a fresh resource loader for every session:
`includeSubagentExtension: false` drops the `subagent` and `comment-threads`
factories for child sessions, while `<inline:message-identity>` is always
included.

### Message Identity (`src/extensions/message-identity/`)

First-party Pi extension (`<inline:message-identity>`, ADR 0019) that stamps
Worker-minted immutable `messageId`s on `user`, `assistant`, and `toolResult`
messages before `session.subscribe` listeners and `sessionManager.appendMessage()`
run:

- **Loading:** registered unconditionally by `makeCreateRuntime()` in
  `src/runtime/runtime-factory.ts` (not via `extension-factories.ts`), covering
  parent sessions, disk reloads, Subagents, and standalone `SessionRegistry`
  test harnesses without duplicating entries if a caller passes factories.
- **Hooks:** resolves `getSessionMessageIdentity(ctx.sessionManager)` on
  `message_start` and `message_end`. Stamps `promptUserId` + `clientPromptText`
  (or a fresh UUID for mid-Turn queued `Pending Message`/`Steering` deliveries)
  in place on `user` messages, coordinates per-attempt `activeAssistantId` across
  `message_start`/`message_end` (replacing `finalMessage` before persistence),
  and stamps `toolResult` messages with the id previously minted in
  `tool_execution_end` (keyed on Pi's real `toolCallId`).
- **Tests:** `tests/unit/extensions/message-identity-extension.test.ts`,
  `tests/unit/sessions/message-identity-gate.test.ts`, and
  `tests/unit/sessions/message-identity-roundtrip.test.ts`.

### Comment Threads (`src/extensions/comment-threads/`)

First-party Pi extension (`<inline:comment-threads>`, ADR 0022) that answers
structured comments inside their own threads during a normal Turn:

- **Tool:** `reply_to_comment({ threadId, text })` records the reply in the
  tool result's `details` (`threadId`, `text`, `userMessageId`, `anchorLabel`,
  `messageId`, `timestamp`); rejected calls (`isError: true`) never project.
  Active-Turn state lives in a private `WeakMap` keyed on the `SessionManager`
  (same pattern as `SessionMessageIdentity`) and clears when the Turn ends.
- **Projection:** `commentThreads` are projected in one pass by
  `src/agui/branch-transcript-projector.ts` from `commentInputs` on `user`
  messages, successful `reply_to_comment` tool results, and
  `custom("comment_thread_resolved")` entries. `SessionSnapshot` exposes
  `commentThreads` and `activeTurnThreadIds`.
- **Live sync:** `sendPrompt` accepts structured `comments`; the collector emits
  the single CUSTOM event `coding_agent_comment_threads_turn_started` on the
  initial user `message_end`, and replies travel over standard
  `TOOL_CALL_*` / `STEP_*` events.
- **Resolution RPC:** `setCommentThreadResolved({ sessionId, project,
  threadId, resolved })` appends `custom("comment_thread_resolved")` and
  returns `{ threadId, resolved }`; unknown session/thread is `404` and a
  running Turn is `409`.
- **Subagents:** excluded by `selectExtensionFactories()` (read-only view).
- **Tests:** `tests/unit/sessions/comment-threads.test.ts`,
  `tests/unit/conformance/rpc-conformance.test.ts`, and the Chatbot's
  comment-thread unit and E2E suites.

### Subagent (`extensions/subagent/`)

First-party Pi extension (`extensions/subagent/`) that registers a `subagent` tool, letting a session delegate self-contained tasks to in-process child sessions (design: `docs/archive/specs/2026-08-02-subagent-extension-design.md`).

- **Loading:** `createExtensionFactories()` builds the named inline factories at boot and `makeCreateRuntime` passes the per-session list through `resourceLoaderOptions.extensionFactories`. First-party extensions register no paths, so their `skills/` (none today) come from `additionalSkillPaths` alongside the built-in `skills/` directory; `getFirstPartySkillPaths()` exists for a future first-party extension that ships its own `skills/` but currently returns none.
- **Anti-recursion:** `makeCreateRuntime(modelId, { includeSubagentExtension: false })` excludes the `subagent` factory; `runSubagent` creates every child runtime that way, so a child never gets the `subagent` tool (max depth 1 by construction) and executes one specific task from a self-contained brief.
- **Injection:** the boot-time closure injects the workspace's `runSubagent` and the synced Gateway catalog (read when the loader calls the factory, after the ModelRuntime cold-start sync), so the tool description carries the real model ids instead of `[]`.
- **Dispatch:** the tool's `execute` resolves the parent Pi session id from `ctx.sessionManager.getSessionId()` and calls the injected `runSubagent()` on the Coding Agent Workspace, which validates `cwd` (must resolve to an existing directory inside the project root, e.g. a worktree) and `model` (strict match; errors carry the full available-models list), then creates the child session.
- **Persistence:** child sessions live under `<CODING_AGENT_SESSIONS_DIR>/subagents/`; `loadSessionFromDisk` resolves each transcript by file name (`<timestamp>_<sessionId>.jsonl`) in that scope's Pi sessions folder and opens it directly (never `SessionManager.list()`, which parses every transcript). The separate subdir is what keeps children out of top-level reloads. They never get a row in the chatbot's `codingAgentSessions` table, so they cannot appear in the sidebar.
- **Events:** `startTurnCollector` (`src/session/turn-collector.ts`) is instantiated per turn by both `sendPrompt` and `runSubagent`. It translates Pi events into the session's `SessionEventLog` and owns the terminal envelope (`RUN_FINISHED` / `RUN_ERROR`), so a failing child prompt closes its log with an error. Subagents fix `emitMessagesSnapshot: false` at instantiation (the dedicated view starts from `getSessionSnapshot`) and pass no git baseline, so they emit neither a MESSAGES_SNAPSHOT nor a files-changed diff. The entry stays in the `sessions` Map after the run so the dedicated UI view can snapshot/stream it; `disposeSession(parent)` reaps registered children.
- **Access guard:** entries carry `parentSessionId`; `getSessionSnapshot`/`getSessionMessages`/`getSessionStatus`/`connectToSession` require the matching `parentSessionId` param for subagent sessions and ignore it for normal ones. A presented `parentSessionId` on the cold path also makes `getSessionMessages` rehydrate from the `subagents/` subdir.
- **Lookup RPC:** `getSubagentSession(parentSessionId, toolCallId)` resolves `toolCallId → { subSessionId, subPiSessionId }` from the in-memory Map or, cold, from the persisted tool result's `details` (rehydrating the child from disk). The chatbot renders a "Ver sesión del subagente" link to the nested route `agent/code/[project]/[sessionId]/subagent/[subSessionId]`.

### Artifacts (`extensions/artifacts/`)

Standalone HTML documents the agent generates for the human to open, such as
architecture reviews from `archify` or `improve-codebase-architecture`. The
skills write to the OS temp directory and `xdg-open` the file. This host is
headless, so the open is a no-op. Publishing replaces "open it" with a Chatbot
view path the user follows in the browser.

- **Contract:** `publish_artifact({ path, name })` copies `path` to
  `<artifactsDir>/<project>/<name>/index.html` (overwriting in place when the
  name repeats). `path` is an `.html`/`.htm` file or a folder holding `index.html`.
  Other inputs, missing paths and unsafe names return an error result. They never
  throw into the agent loop. The project is `projectSlug(ctx.cwd)`.
- **Returned path:** `/agent/code/<project>/<sessionId>/artifacts/<name>`, encoded
  per segment. It is Chatbot-relative: no host and no worker port. The session id
  comes from `ctx.sessionManager.getSessionId()`.
- **Serving:** the worker serves nothing over HTTP. The Chatbot reads the artifacts
  root directly (`codingAgentArtifactsDir`) through its own authenticated route.
  See the chatbot's artifact view.
- **Where files land:** `CODING_AGENT_ARTIFACTS_DIR` (`codingAgentArtifactsDir`),
  default `packages/coding-agent/.pi/artifacts/`, gitignored.
- **No implicit publishing:** nothing publishes on `write`. Only the explicit tool
  call does, so a repo file or temp file is never published by accident.
- **`/artifacts` command:** lists `<project>/<name>` entries with their view paths
  for the current session.
- **Mobile-first:** artifacts are opened on phones as much as on desktops, so
  `skills/mobile-first-artifacts/SKILL.md` carries the authoring rules.
- **Subagents:** not excluded by `selectExtensionFactories()`, so child sessions get the
  tool too (with the sandbox `artifactsDir` injected by the same factory).
- **Tests:** `tests/unit/artifacts/artifacts.test.ts` (layout, overwrite, rejection, view
  path), `tests/unit/artifacts/artifacts-extension.test.ts` (tool boundary, command,
  no hook), `tests/unit/artifacts/artifacts-server.test.ts` (the worker no longer serves
  `/artifacts`).

### CodeGraph (`extensions/codegraph/`)

First-party Pi extension (`extensions/codegraph/index.ts`) aligned with the official CodeGraph MCP default surface (`codegraph_explore` alone + compact `SERVER_INSTRUCTIONS`). CodeGraph is an optional host-level CLI tool (`~/.local/bin/codegraph`), not a `package.json` dependency.

- **Version gates:** requires `codegraph >= 1.4.0` to register (`codegraph explore`), and gates linked worktree seeding to `>= 1.6.4` (shared semver helper in `src/extensions/semver.ts`, also used by `rtk`).
- **Opt-in by index:** checks for `.codegraph/codegraph.db` in `ctx.cwd` on `session_start` and `before_agent_start`, stripping `codegraph_explore` via `pi.setActiveTools()` and skipping prompt instructions when absent (manual initialization by the user).
- **Linked git worktree seeding:** when `session_start` runs in a linked git worktree without `.codegraph/codegraph.db` and the main checkout has one (and `codegraph >= 1.6.4`), `seedWorktreeCodegraphIndex()` clones a consistent SQLite snapshot via `VACUUM INTO` (capturing WAL state without copying daemon/lock files) so the worktree gets its own index immediately; the first `codegraph_explore` call then runs `codegraph sync -q` to reconcile branch diffs.
- **Auto-sync:** runs `codegraph sync -q` lazily after `edit`/`write` calls and uses CodeGraph's adaptive output budget unless `maxFiles` is specified.
- **Tests:** `tests/unit/extensions/codegraph.test.ts`.

### RTK (`extensions/rtk/`)

First-party Pi extension (`extensions/rtk/index.ts`) adapting `rtk init --agent pi` for the worker harness.

- **Shell (`tool_call`):** intercepts `bash` commands not already prefixed with `rtk ` and rewrites them via `rtk rewrite` (exit `0`/`3` rewrite, `1` passthrough, `2` block with reason). Fails open if `rtk` (`>= 0.23.0`) is missing.
- **Native search tools (`tool_result`):** pipes large `grep` and `find` outputs (`>= 1500` chars) through `rtk pipe` with a strict never-worse size guard.
- **Native `read` (`tool_result`, whole-file only):** condenses only lockfiles (`> 100` lines) via `rtk read -l aggressive -m 60`. Code and `.log` reads stay verbatim — session-log analysis showed code outlines triggered ranged re-reads in 79% of cases, cancelling the gross token saving; CodeGraph covers structural exploration. Ranged reads (`offset`/`limit`), small files, and images stay verbatim.
- **Subagents:** included in child sessions via `selectExtensionFactories()`.
- **Tests:** `tests/unit/extensions/rtk.test.ts`.

### Commit Attribution (`extensions/commit-attribution/`)

First-party Pi extension (`extensions/commit-attribution/`) that injects model-specific git commit attribution instructions into the system prompt.

- **Dynamic adaptation:** hooks into `before_agent_start` on every turn, reading `ctx.model` (name or id) and appending the exact `Co-Authored-By: <model>` trailer requirement to `event.systemPrompt`. If the session switches models mid-flight (via turn configuration), the system prompt dynamically updates for the next turn.
- **Subagents:** included for subagents as well as orchestrators, ensuring delegated tasks also commit with appropriate attribution.
- **Tests:** `tests/unit/extensions/commit-attribution-extension.test.ts`.
