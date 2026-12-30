import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import registerArtifactsExtension from "../extensions/artifacts/index";
import registerCodegraphExtension from "../extensions/codegraph/index";
import registerCommitAttributionExtension from "../extensions/commit-attribution/index";
import {
  COMMENT_THREADS_EXTENSION_NAME,
  default as registerCommentThreadsExtension,
} from "../extensions/comment-threads/index";
import registerRtkExtension from "../extensions/rtk/index";
import registerSubagentExtension from "../extensions/subagent/index";
import { GATEWAY_PROVIDER_ID, type GatewayCatalog } from "../runtime/gateway-catalog";
import type { WorkerRuntimeConfig } from "../runtime/runtime-config";
import type { SubagentRunner } from "../subagent/subagent-types";

/** Name of the named inline extension that carries the delegation tool. */
export const SUBAGENT_EXTENSION_NAME = "subagent";

/**
 * The part of the boot-time Coding Agent Workspace the factories capture. Kept
 * narrow so an extension receives only injected paths, the synced catalog and
 * the Subagent runner — never ambient config or a process-wide registry.
 */
export interface ExtensionWorkspace {
  /** Frozen, fully resolved config of the active Environment/sandbox. */
  readonly config: Readonly<Required<WorkerRuntimeConfig>>;
  /** Catalog snapshot, synced before a session runtime loads its extensions. */
  readonly catalog: Pick<GatewayCatalog, "entries">;
  /** Workspace-owned Subagent dispatch, injected instead of published globally. */
  runSubagent: SubagentRunner;
}

export interface ExtensionFactoriesOptions {
  /** `false` for child (Subagent) sessions: they must not get the delegation tool. */
  includeSubagentExtension?: boolean;
}

/**
 * Named `extensionFactories` for the first-party extensions, built once at
 * boot around the workspace instance (ADR 0017, ticket 02).
 *
 * Pi calls these closures in the worker's own module graph, so the extensions
 * import worker code directly and receive their dependencies by injection —
 * no jiti second universe, no `globalThis` bridge, no config overrides. Named
 * inline extensions are listed as `<inline:name>` in the startup Extensions
 * list. The closures only read the workspace; they register tools/hooks and
 * start no background resources, so running once per session loader is safe.
 */
export function createExtensionFactories(
  workspace: ExtensionWorkspace,
): readonly InlineExtension[] {
  return [
    {
      name: "artifacts",
      // The active sandbox's artifactsDir comes from the frozen workspace
      // config, not from `getArtifactsDir()` resolving the host bundle.
      factory: (pi) => registerArtifactsExtension(pi, workspace.config),
    },
    {
      name: "codegraph",
      factory: (pi) => registerCodegraphExtension(pi),
    },
    {
      name: "commit-attribution",
      factory: (pi) => registerCommitAttributionExtension(pi),
    },
    {
      name: COMMENT_THREADS_EXTENSION_NAME,
      factory: (pi) => registerCommentThreadsExtension(pi),
    },
    {
      name: "rtk",
      factory: (pi) => registerRtkExtension(pi),
    },
    {
      name: SUBAGENT_EXTENSION_NAME,
      factory: (pi) =>
        registerSubagentExtension(pi, {
          runner: (parentSessionId, toolCallId, params, signal) =>
            workspace.runSubagent(parentSessionId, toolCallId, params, signal),
          // Read at registration time, NOT at boot: makeCreateRuntime obtains
          // the shared ModelRuntime (and with it the cold-start catalog sync)
          // before the resource loader invokes this factory. That is how the
          // tool description sees the synced Gateway models instead of [].
          models: workspace.catalog.entries.map(
            (entry) => `${GATEWAY_PROVIDER_ID}/${entry.id}`,
          ),
        }),
    },
  ];
}

/**
 * Assemble the factory list for one session. The SDK builds a fresh
 * `DefaultResourceLoader` per `createAgentSessionServices()` call, but the
 * caller — not the SDK — decides which factories that loader receives.
 * Excluding `subagent` here is the structural anti-recursion guard (a child
 * must never be able to dispatch another Subagent); Subagents are also
 * read-only with respect to Comment Threads, so `comment-threads` is excluded
 * from child sessions too.
 */
const EXCLUDED_IN_SUBAGENT_EXTENSIONS: ReadonlySet<string> = new Set([
  SUBAGENT_EXTENSION_NAME,
  COMMENT_THREADS_EXTENSION_NAME,
]);

export function selectExtensionFactories(
  factories: readonly InlineExtension[],
  options: ExtensionFactoriesOptions = {},
): InlineExtension[] {
  if (options.includeSubagentExtension !== false) return [...factories];
  return factories.filter(
    (extension) =>
      typeof extension === "function" ||
      !EXCLUDED_IN_SUBAGENT_EXTENSIONS.has(extension.name),
  );
}
