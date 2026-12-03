import {
  resolveWorkerRuntimeConfig,
  type WorkerRuntimeConfig,
} from "../runtime/runtime-config";
import { CodingAgentWorkspace } from "./coding-agent-workspace";

/**
 * The only place that constructs a `CodingAgentWorkspace` (ADR 0017).
 *
 * The composition root (`startHttpTransport`) calls it once at boot with the
 * Environment's config override; tests call it with their own sandbox config.
 * Resolving here means the instance always receives a complete, frozen config —
 * no ambient overrides and no second owner of worker state.
 *
 * The ESLint rule `no-restricted-syntax` in the root `eslint.config.mjs`
 * forbids `new CodingAgentWorkspace` everywhere else under
 * `packages/coding-agent/src/**`.
 */
export function createCodingAgentWorkspace(
  config: WorkerRuntimeConfig = {},
): CodingAgentWorkspace {
  return new CodingAgentWorkspace(resolveWorkerRuntimeConfig(config));
}
