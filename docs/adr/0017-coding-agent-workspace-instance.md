---
status: accepted
date: 2026-12-03
---

# The Coding Agent Worker's state belongs to one boot-time instance

## Context

The worker's runtime state had no owner. It lived in module-level singletons that
any module could read or overwrite, and the only thing tying them together was a
process-wide config bus:

- `session-registry.ts` exported `export const sessionRegistry = new SessionRegistry()`.
- `runtime-overrides.ts` held `let overrides: WorkerRuntimeConfig = {}`. The
  composition root resolved the config once and registered it there so the
  singletons, the session-manager facade, the runtime factory and the path
  resolvers could read "the config of the process" without plumbing a parameter.
  In Production and Development the registered values were always identical to
  the active Environment bundle (a semantic no-op); the only real overrides were
  the three unit-test sandboxes that called
  `startHttpTransport({ runtimeConfig: ctx.workerConfig })`. The module was a
  test injection channel, not operational configuration. It also reached further
  than the singleton table suggested: `runtime-config.ts`, `models.ts`,
  `pi-packages.ts`, `paths.ts`, `runtime-factory.ts` and `session-registry.ts`
  all read `getWorkerRuntimeConfig()`.
- `gateway-catalog.ts` kept `syncedCatalog` at module scope; `model-runtime.ts`
  kept the shared `runtimePromise`, its config-invalidation key and the
  in-flight refresh dedupe at module scope as well.
- `session-manager.ts` had become a facade: 17 one-line delegations to
  `SessionRegistry` / `TurnRunner` / `SessionQueries`, three re-export
  statements, and the code it actually owned (`getAvailableModels` with ADR
  0010's per-read hot reload, `runSubagent` and its three helpers, plus the
  `TurnRunner` / `SessionQueries` instances). `rpc-methods.ts` was its only
  production importer.
- Three test hooks (`resetWorkerRuntimeConfigForTests`,
  `resetGatewayCatalogForTests`, `resetModelRuntimeForTests`) existed only to
  clear that module state between tests, substituting for real initialization.

This made the worker hard to reason about and hard to test: a test could change
the config of another module's singleton, and no boot-time object could be
pointed at as "the worker". The Subagent path showed the sharpest edge:
`runSubagent` called `getAvailableModels()` without passing its config, so the
child could silently consult a different catalog than its parent.

The `POST /rpc` contract did not need any of this. Its 18 method names, params
and results are owned by `protocol.ts` / `rpc-trace.ts` (ADR 0016) and its
client is `coding-agent/client`; only the internal destination of a handler was
tied to the facades.

## Decision

### 1. One instance, created at boot, with a frozen config

`src/workspace/coding-agent-workspace.ts` declares `CodingAgentWorkspace`, an
**instance-scoped** object (one per process, not one per session). Its
constructor receives the **resolved** `WorkerRuntimeConfig` and freezes it. As
fields it owns:

- the Gateway model catalog (`GatewayCatalog`): a cold-start sync on the first
  model read and a **refresh on every `getAvailableModels()` read**, preserving
  ADR 0010 hot reload — not a sync-once snapshot;
- the shared `ModelRuntime` (`WorkerModelRuntime`), including the in-flight
  refresh dedupe and the cold-start failure policy;
- the session registry as a private field, together with the `TurnRunner` and
  `SessionQueries` instances built on it;
- `runSubagent` and its helpers, moved from `session-manager.ts` without a
  rewrite.

Because the config is frozen, the old "invalidate the cached runtime when a
caller injects a different config" key is unnecessary: a different config means
a different workspace. `runSubagent` now calls `this.getAvailableModels()`, so
parent and child read the same catalog and the same frozen credentials.

Scope is deliberately strict: only what existed today was relocated. The idle
session reaper, a uniform Subagent guard and a single `isRunning` check remain
out of scope.

### 2. Exactly one construction site

`createCodingAgentWorkspace(config)` lives in its own file
(`src/workspace/create-coding-agent-workspace.ts`) and is the **only** place that
evaluates `new CodingAgentWorkspace`. The composition root
(`startHttpTransport`) resolves the config and calls it; tests call it with
their own sandbox config and inject the resulting workspace explicitly through
`startHttpTransport({ workspace })`.

A scoped `no-restricted-syntax` rule in the root `eslint.config.mjs` forbids
`new CodingAgentWorkspace` under `packages/coding-agent/src/**` outside that
file. It uses an explicit `basePath` anchored to the repo root: the coding-agent
lint script passes `--config ../../eslint.config.mjs`, which makes ESLint's
default `basePath` the package cwd, so a repo-relative `files` glob would
otherwise never match. `tests/**` is outside `files`, so tests may build their
own workspaces.

### 3. The facade is dissolved; the wire is unchanged

`session-manager.ts` is deleted. `rpc-methods.ts` no longer exports a
module-level `RPC_METHODS` object: `createRpcMethods(workspace)` returns the same
declarative table bound to the instance, and `handleRpc(body, methods)` receives
it from the transport. Every handler calls a workspace method instead of a free
function. The 18 RPC names, their validation, params payloads and results are
untouched, and `coding-agent/client` / `coding-agent/protocol` (and the eight
subpaths pinned by `public-surface.test.ts`) are unchanged. The Chatbot sees no
difference.

The `globalThis` Subagent bridge and the duplicated Subagent collector did not
survive this effort: ticket 02 registered the first-party extensions
in-process as named `extensionFactories` and deleted the bridge, and ticket 03
unified parents and Subagents on the shared `startTurnCollector`. Both
follow-ups landed in the same effort as this decision.

### 4. Ambient configuration is gone

`runtime-overrides.ts` is deleted. `resolveGatewayRuntimeConfig` and
`resolveWorkerRuntimeConfig` merge only explicit overrides with the active
Environment bundle (ADR 0011). The path resolvers in `paths.ts`, `models.ts`
and `pi-packages.ts` are pure over `explicit override → Environment bundle →
package fallback`; their `get*()` wrappers resolve the Environment bundle for
callers that hold no workspace (extensions, scripts). Every consumer inside the
worker receives the frozen config explicitly: the registry, the runtime
factory, `getAvailableModels`, `runSubagent`, and the catalog/runtime holders.

Until first-party extensions are registered in-process, the artifacts extension
accepts an optional explicit `artifactsDir`; when Pi loads it with only the
extension API it falls back to the Environment bundle, exactly as Production did
before. Tests inject their sandbox root through that parameter.

### 5. Tests own their state

The three reset hooks are deleted along with every call site. A unit test that
needs worker state builds a workspace (usually from
`createTestWorkerContext().workerConfig`) and seeds that instance's private
registry through its read-only accessor. A fresh workspace starts with an empty
catalog snapshot and no cached runtime, so no reset is needed. The three HTTP
sandboxes inject their workspace into `startHttpTransport` instead of
registering process-wide overrides.

## Considered Options

- **Keep the singletons and the overrides bus.** Smallest change, but leaves the
  config mutable process-wide, keeps the test-only injection channel as
  production machinery and gives the worker state no owner.
- **A workspace per session.** Would break the deliberate sharing of the
  `ModelRuntime` (too heavy and lock-prone on `auth.json` to build per session)
  and of the session registry, which parents and Subagents must both see.
- **Keep `session-manager.ts` as a compatibility shim over the workspace.**
  Rejected: it would preserve the wide facade interface, duplicate every
  handler call and leave two internal destinations for the same RPC.
- **Eager catalog sync during `startHttpTransport`.** Rejected: the cold-start
  sync already has a defined fail-fast contract (a dead Gateway makes the first
  model read fail), and an eager fire-and-forget fetch at boot would swallow or
  race it. The workspace owns the initial sync; the per-read refresh is what ADR
  0010 actually requires.
- **A package-local ESLint config.** Rejected: the root flat config already
  governs this package; adding a third config file buys no precision once
  `basePath` is set correctly.

## Consequences

- **One owner.** Anything that needs worker state receives the workspace or a
  method on it; nothing reads an ambient config or a module-level singleton.
- **Frozen config at boot.** Production and Development still resolve the same
  bundle values; tests inject a complete sandbox config instead of mutating a
  process-wide variable. `no-process-env-mutations.test.ts` and the public
  surface tests keep their guarantees.
- **Hot reload preserved.** `getAvailableModels()` still re-syncs on every read
  (in-flight deduped, last-good-catalog fallback on failure); the catalog
  snapshot and the `ModelRuntime` simply belong to the instance now.
- **Subagent consistency.** The child's available models come from the same
  frozen config as its parent's.
- **No wire change.** RPC method names, payloads, error framing and the client
  contract are unaffected; only the internal destination changed.
- **Tests are independent.** No reset hook, no cross-test module state, and a
  per-suite workspace whose registry/catalog/runtime start empty.
- **Follow-ups landed in this effort.** The `globalThis` Subagent bridge and
  the jiti-loaded first-party extensions are gone (ticket 02 registers the
  extensions in-process), as is the duplicated Subagent collector (ticket 03
  unifies it with the parent's `startTurnCollector`). The idle-session reaper,
  a uniform Subagent guard and a single `isRunning` check remain future work.

## Related

- [ADR 0002](./0002-runtime-pi-aislado-por-entorno.md) — per-Environment Pi
  runtime directories, now carried by the frozen workspace config.
- [ADR 0010](./0010-model-gateway-desacoplado.md) — the Gateway catalog hot
  reload this decision preserves.
- [ADR 0011](./0011-configuracion-tipada-por-entorno-y-seleccion-por-argv.md) —
  typed per-Environment configuration; the ambient override bus is retired.
- [ADR 0013](./0013-model-gateway-testing-and-social-unit-tests.md) — official
  testing toolkit, consumer-owned scenarios.
- [ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md) — the
  `/rpc` wire contract that stays unchanged.
