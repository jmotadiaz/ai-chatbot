/**
 * Compatibility entrypoint. The first-party extension now lives in the
 * worker's own module graph (`src/extensions/`) and is registered by a named
 * `extensionFactories` closure; this file is NOT passed to
 * `additionalExtensionPaths`. It only keeps the historical path usable for
 * direct callers (tests and scripts).
 */
export * from "../../src/extensions/commit-attribution/index";
export { default } from "../../src/extensions/commit-attribution/index";
