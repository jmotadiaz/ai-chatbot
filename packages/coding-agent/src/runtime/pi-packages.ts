import path from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { config } from "config";
import { PACKAGE_ROOT, pickOverride, resolveOverride } from "./paths";
import type { WorkerRuntimeConfig } from "./runtime-config";

/**
 * External Pi packages the worker loads from pinned, worker-owned checkouts.
 *
 * The Pi SDK resolves their entrypoints through
 * `resourceLoaderOptions.additionalExtensionPaths`, the programmatic equivalent
 * of `pi -e <file>`. Checkouts are kept inside `.pi/packages/` instead of being
 * installed with `pi install`, which would change machine-wide Pi settings.
 *
 * External packages deliberately keep this path-based (jiti) route: their code
 * is isolated from the worker's module graph. The five first-party extensions
 * under `extensions/` are instead registered as named in-process
 * `extensionFactories` (ADR 0017, ticket 02), so no first-party path belongs
 * in `additionalExtensionPaths`.
 */
export interface PiPackage {
  name: string;
  repo: string;
  /** Pinned git ref. Tags keep worker startups reproducible and offline-safe. */
  defaultRef: string;
  /**
   * Extension entrypoints loaded from the checkout instead of handing Pi the
   * package root.
   */
  extensionEntrypoints: string[];
}

export const PI_PACKAGES: PiPackage[] = [];

/** Directory holding the worker-owned package checkouts (DI-resolvable). */
export function resolvePiPackagesDir(
  cfg?: Pick<WorkerRuntimeConfig, "piPackagesDir">,
): string {
  return resolveOverride(
    pickOverride(cfg?.piPackagesDir, config.codingAgentPiPackagesDir()),
    path.join(PACKAGE_ROOT, ".pi", "packages"),
  );
}

export function getPiPackagesDir(): string {
  return resolvePiPackagesDir();
}

export function getPiPackagePath(
  pkg: PiPackage,
  cfg?: Pick<WorkerRuntimeConfig, "piPackagesDir">,
): string {
  return path.join(resolvePiPackagesDir(cfg), pkg.name);
}

/**
 * Ref to check out. Always the pinned one: `packages/config` is the only
 * configuration source (ADR 0011) and there are no environment-variable
 * overrides a subprocess could inherit.
 */
export function getPiPackageRef(pkg: PiPackage): string {
  return pkg.defaultRef;
}

/** Extension files handed to Pi without loading their package manifests. */
export function getPiPackageExtensionPaths(
  cfg?: Pick<WorkerRuntimeConfig, "piPackagesDir">,
): string[] {
  return PI_PACKAGES.flatMap((pkg) =>
    pkg.extensionEntrypoints.map((entrypoint) =>
      path.join(getPiPackagePath(pkg, cfg), entrypoint),
    ),
  ).filter((entrypoint) => existsSync(entrypoint));
}

/** In-process first-party extensions (their `skills/` subdirs, if any). */
const FIRST_PARTY_EXTENSIONS_DIR = path.join(PACKAGE_ROOT, "src", "extensions");

/**
 * Built-in skills directory (`skills/`).
 * Standalone skills that require no TypeScript entrypoint or runtime hooks.
 */
export const BUILTIN_SKILLS_DIR = path.join(PACKAGE_ROOT, "skills");

/** Built-in skill dirs for `additionalSkillPaths` (standalone skills under `skills/`). */
export function getBuiltinSkillPaths(): string[] {
  if (!existsSync(BUILTIN_SKILLS_DIR)) return [];
  return [BUILTIN_SKILLS_DIR];
}

/** First-party skill dirs for `additionalSkillPaths` (extensions register in-process). */
export function getFirstPartySkillPaths(): string[] {
  if (!existsSync(FIRST_PARTY_EXTENSIONS_DIR)) return [];
  return readdirSync(FIRST_PARTY_EXTENSIONS_DIR, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        existsSync(path.join(FIRST_PARTY_EXTENSIONS_DIR, d.name, "skills")),
    )
    .map((d) => path.join(FIRST_PARTY_EXTENSIONS_DIR, d.name, "skills"))
    .sort();
}
