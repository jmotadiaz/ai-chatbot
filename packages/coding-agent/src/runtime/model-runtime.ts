import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getTraceLogger } from "tracing";
import { ensureGatewayModelsJson, type GatewayCatalog } from "./gateway-catalog";
import {
  resolveGatewayRuntimeConfig,
  type GatewayRuntimeConfig,
} from "./runtime-config";

/**
 * Instance-scoped owner of the shared `ModelRuntime` (ADR 0017).
 *
 * The SDK replaced the old synchronous `AuthStorage` + `ModelRegistry` pair
 * with a single async facade that owns credentials (auth.json), the model
 * catalog (models.json), provider composition, and request-auth assembly.
 * `ModelRuntime.create()` restores caches and composes providers, so it is
 * too heavy — and too lock-prone on `auth.json` — to build per session.
 * Sessions (including subagent runtimes) therefore share one instance.
 *
 * `ModelRuntime` is NOT bound to a cwd: `authPath` and `modelsPath` are
 * injected through the frozen Gateway config of the owning Coding Agent
 * Workspace (ADR 0002 v2, per-environment paths, never the machine-wide
 * `~/.pi/agent`), so sharing across sessions cannot leak credentials between
 * environments. Because that config is frozen, the old "invalidate when a
 * caller injects a different config" cache key is no longer needed: a
 * different config means a different workspace.
 *
 * Network parity with the pre-0.80.8 behavior: catalog creation stays
 * file-backed only (`allowModelNetwork: false`, `refreshOnCreate: false`).
 * The worker never refreshes provider catalogs at runtime; call
 * `runtime.refresh()` explicitly if that ever changes.
 */
export class WorkerModelRuntime {
  private runtimePromise: Promise<ModelRuntime> | undefined;
  private refreshInFlight: Promise<void> | undefined;

  constructor(
    private readonly config: Required<GatewayRuntimeConfig>,
    private readonly catalog: GatewayCatalog,
  ) {}

  /**
   * The workspace's single runtime. The cold-start catalog sync happens here,
   * before `ModelRuntime.create()`: `models.json`/`auth.json` must describe the
   * single `model-gateway` provider, and a dead Gateway must fail fast instead
   * of silently starting with an empty model list.
   */
  get(): Promise<ModelRuntime> {
    this.runtimePromise ??= (async () => {
      await this.catalog.ensure();
      return ModelRuntime.create({
        authPath: this.config.authJsonPath,
        modelsPath: this.config.modelsJsonPath,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
    })().catch((error) => {
      // Allow a later caller to retry instead of caching a rejected promise.
      this.runtimePromise = undefined;
      getTraceLogger("worker").error("modelruntime.create_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    });
    return this.runtimePromise;
  }

  /**
   * Re-sync the Model Catalog from the Gateway so a model published in
   * `config.yaml` reaches the code-chat picker without a worker restart
   * (ADR 0010). Called by `CodingAgentWorkspace.getAvailableModels()` before
   * every availability read — no TTL: the read is SSR-only and the refresh
   * costs ~20 ms, hidden behind the SSR `Promise.all`.
   *
   * In-flight deduplication: concurrent callers share the same refresh instead
   * of stacking fetches/rewrites.
   *
   * Failure policy: if the Gateway is unreachable mid-life, the last good
   * catalog (workspace snapshot + `models.json` + `ModelRuntime` state) is
   * kept and the failure is logged as a warning — `getAvailableModels` answers
   * with what it already has. With no catalog yet (cold start) the initial
   * load behavior is preserved: the error propagates.
   */
  refresh(): Promise<void> {
    this.refreshInFlight ??= this.refreshOnce().finally(() => {
      this.refreshInFlight = undefined;
    });
    return this.refreshInFlight;
  }

  private async refreshOnce(): Promise<void> {
    const log = getTraceLogger("worker");
    // Cold start: the lazy initial sync (`catalog.ensure` inside `get`) already
    // fetches the catalog — just build the runtime and let its errors propagate,
    // as the startup path always did.
    if (this.catalog.entries.length === 0) {
      await this.get();
      return;
    }
    try {
      const catalog = await this.catalog.refresh();
      const runtime = await this.get();
      // Re-read the rewritten models.json into the live runtime (file-backed,
      // `allowNetwork: false` — no provider network refresh) so new ids resolve
      // through the shared instance sessions already hold.
      await runtime.refresh({ allowNetwork: false });
      log.info("gateway.catalog.refreshed", { models: catalog.length });
    } catch (error) {
      // Keep the last good catalog; a dead Gateway must not take
      // getAvailableModels (and with it the SSR of the code-chat page) down.
      log.warn("gateway.catalog.refresh_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * Cold-start runtime for callers that have no workspace (a standalone
 * `SessionRegistry` in a unit test). Deliberately stateless: it does not cache
 * or own a catalog snapshot, because the worker's runtime state belongs to the
 * Coding Agent Workspace (ADR 0017).
 */
export async function createStandaloneModelRuntime(
  options?: GatewayRuntimeConfig,
): Promise<ModelRuntime> {
  const resolved = resolveGatewayRuntimeConfig(options);
  await ensureGatewayModelsJson(resolved);
  return ModelRuntime.create({
    authPath: resolved.authJsonPath,
    modelsPath: resolved.modelsJsonPath,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
}
