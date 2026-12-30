import type { FileBrowserScope } from "./types";

/** How a Markdown link inside a rendered note resolves for navigation. */
export type NoteLinkResolution =
  | { kind: "navigate"; path: string }
  /** Looks like a note link but is unsafe (escapes the root, malformed). */
  | { kind: "unsafe" }
  /** Not a note link: external URL, fragment, or a non-`.md` relative. */
  | { kind: "other" };

/** Normalized File Browser location derived from the URL. */
export interface FileBrowserLocation {
  scope: FileBrowserScope;
  /**
   * Effective directory whose listing is shown. In `uncommitted` it is always
   * empty; in `tree` with a file open it is the file's dirname.
   */
  dir: string;
  file: string | null;
  /** Optional 1-indexed line to focus once the open file finishes loading. */
  line?: number;
}

export interface FileBrowserSearchParams {
  scope?: string | string[];
  dir?: string | string[];
  file?: string | string[];
  line?: string | string[];
}

export interface FileBrowserBreadcrumb {
  label: string;
  href: string;
}

export type FileBrowserLocationInput =
  | FileBrowserSearchParams
  | { get(name: string): string | null };

function param(
  searchParams: FileBrowserLocationInput,
  name: keyof FileBrowserSearchParams,
): string | undefined {
  if (typeof (searchParams as { get?: unknown }).get === "function") {
    return (
      (searchParams as { get(name: string): string | null }).get(name) ??
      undefined
    );
  }
  const value = (searchParams as FileBrowserSearchParams)[name];
  return typeof value === "string" ? value : undefined;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function parseLineParam(raw: string | undefined): number | undefined {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return undefined;
  const line = Number(raw);
  return isPositiveInteger(line) && Number.isSafeInteger(line)
    ? line
    : undefined;
}

/**
 * A project-root-relative POSIX path that is safe to echo into URLs and
 * file-browser state: non-empty, relative, and free of traversal segments.
 * Actual filesystem access is still validated server-side.
 */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.endsWith("/")) return false;
  if (path.includes("\\") || path.includes("\0")) return false;
  const segments = path.split("/");
  return segments.every((s) => s.length > 0 && s !== "." && s !== "..");
}

export function dirname(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

function effectiveDir(location: FileBrowserLocation): string {
  if (location.scope !== "tree") return "";
  if (location.file) return dirname(location.file);
  return location.dir && isSafeRelativePath(location.dir) ? location.dir : "";
}

/**
 * Parse and validate the route's search params into a normalized location.
 * Shared by the server page (first SSR render) and the client view (live
 * `useSearchParams()`), so both agree on what a URL means. Invalid params
 * degrade to the root listing of their scope instead of breaking the page.
 *
 * Canonical rules: `dir` is ignored in `uncommitted`; in `tree` a present
 * `file` always wins and its dirname is the effective directory.
 */
export function parseFileBrowserLocation(
  searchParams: FileBrowserLocationInput,
): FileBrowserLocation {
  const rawScope = param(searchParams, "scope");
  const scope: FileBrowserScope = rawScope === "tree" ? "tree" : "uncommitted";
  const rawFile = param(searchParams, "file");
  const file = rawFile && isSafeRelativePath(rawFile) ? rawFile : null;
  const line = file ? parseLineParam(param(searchParams, "line")) : undefined;
  const withLine = line !== undefined ? { line } : {};

  if (scope === "uncommitted") {
    return { scope, dir: "", file, ...withLine };
  }
  if (file) {
    return { scope, dir: dirname(file), file, ...withLine };
  }
  const rawDir = param(searchParams, "dir");
  const dir = rawDir && isSafeRelativePath(rawDir) ? rawDir : "";
  return { scope, dir, file: null };
}

/**
 * Canonical query string for a location. In `scope=tree` the `dir` param is
 * emitted only when no file is open; with a file open it is always derivable
 * from the file's dirname. `uncommitted` never emits `dir`.
 */
export function fileBrowserLocationSearch(
  location: FileBrowserLocation,
): string {
  const params = new URLSearchParams();
  params.set("scope", location.scope);
  const file =
    location.file && isSafeRelativePath(location.file) ? location.file : null;
  if (location.scope === "tree") {
    if (file) {
      params.set("file", file);
      if (isPositiveInteger(location.line)) {
        params.set("line", String(location.line));
      }
    } else {
      const dir =
        location.dir && isSafeRelativePath(location.dir) ? location.dir : "";
      if (dir) params.set("dir", dir);
    }
  } else if (file) {
    params.set("file", file);
    if (isPositiveInteger(location.line)) {
      params.set("line", String(location.line));
    }
  }
  return params.toString();
}

function sortedQueryEntries(
  input: FileBrowserLocationInput,
): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  const withEntries = input as {
    entries?: () => Iterable<[string, string]>;
  };
  if (typeof withEntries.entries === "function") {
    for (const [key, value] of withEntries.entries()) entries.push([key, value]);
  } else {
    const object = input as FileBrowserSearchParams;
    for (const key of ["scope", "dir", "file", "line"] as const) {
      const value = object[key];
      if (typeof value === "string") {
        entries.push([key, value]);
      } else if (Array.isArray(value)) {
        for (const item of value) entries.push([key, String(item)]);
      }
    }
  }
  return entries.sort(([aKey, aValue], [bKey, bValue]) => {
    if (aKey !== bKey) return aKey < bKey ? -1 : 1;
    if (aValue !== bValue) return aValue < bValue ? -1 : 1;
    return 0;
  });
}

/**
 * True only when the query string carries invalid, redundant or contradictory
 * params that canonicalization must clean up. Valid params in a different
 * order (and a bare `/files` defaulting to `scope=uncommitted`) need no history
 * replace; their parsed location is already canonical.
 */
export function fileBrowserSearchNeedsCanonicalization(
  searchParams: FileBrowserLocationInput,
): boolean {
  const location = parseFileBrowserLocation(searchParams);
  const rawEntries = sortedQueryEntries(searchParams);
  if (rawEntries.length === 0) return false;
  const canonicalEntries = sortedQueryEntries(
    new URLSearchParams(fileBrowserLocationSearch(location)),
  );
  if (rawEntries.length !== canonicalEntries.length) return true;
  return rawEntries.some(
    ([key, value], index) =>
      key !== canonicalEntries[index]![0] ||
      value !== canonicalEntries[index]![1],
  );
}

/** Single canonical builder for every File Browser URL. */
export function fileBrowserLocationHref(
  project: string,
  sessionId: string,
  location: FileBrowserLocation,
): string {
  const search = fileBrowserLocationSearch(location);
  return `/agent/code/${encodeURIComponent(project)}/${encodeURIComponent(sessionId)}/files?${search}`;
}

/** Deep link into the diff view of an uncommitted change. */
export function diffViewHref(
  project: string,
  sessionId: string,
  path: string,
): string {
  return fileBrowserLocationHref(project, sessionId, {
    scope: "uncommitted",
    dir: "",
    file: path,
  });
}

/** Deep link into the full-file view. */
export function fileViewHref(
  project: string,
  sessionId: string,
  path: string,
  line?: number,
): string {
  return fileBrowserLocationHref(project, sessionId, {
    scope: "tree",
    dir: dirname(path),
    file: path,
    ...(isPositiveInteger(line) ? { line } : {}),
  });
}

/** Deep link into a directory listing of the tree scope. */
export function dirViewHref(
  project: string,
  sessionId: string,
  dir: string,
): string {
  return fileBrowserLocationHref(project, sessionId, {
    scope: "tree",
    dir,
    file: null,
  });
}

/** Folder breadcrumbs derived from the location's effective directory. */
export function breadcrumbsForLocation(
  project: string,
  sessionId: string,
  location: FileBrowserLocation,
): FileBrowserBreadcrumb[] {
  const crumbs: FileBrowserBreadcrumb[] = [
    { label: project, href: dirViewHref(project, sessionId, "") },
  ];
  const dir = effectiveDir(location);
  if (!dir) return crumbs;
  let current = "";
  for (const segment of dir.split("/")) {
    current = current ? `${current}/${segment}` : segment;
    crumbs.push({
      label: segment,
      href: dirViewHref(project, sessionId, current),
    });
  }
  return crumbs;
}

const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const MD_SUFFIX = /\.md$/i;

/**
 * Resolve a Note Link (a Markdown relative link to a `.md` file) against the
 * directory of the file that contains it, per the vault-link convention.
 * Fragments are ignored for now (the destination opens at its top), percent
 * escapes are decoded, and only links that stay inside the project root can
 * navigate: everything else is classified so the caller renders it without
 * navigation instead of leaking a broken external link.
 */
export function resolveNoteLink(
  href: string | undefined,
  containerFile: string | null,
): NoteLinkResolution {
  if (!href || !containerFile) return { kind: "other" };
  if (href.startsWith("//") || EXTERNAL_SCHEME.test(href)) {
    return { kind: "other" };
  }

  let path = href;
  try {
    path = decodeURIComponent(path);
  } catch {
    return { kind: "unsafe" };
  }
  if (path.includes("\\") || path.includes("\0") || path.startsWith("/")) {
    return { kind: "unsafe" };
  }

  const hash = path.indexOf("#");
  if (hash !== -1) path = path.slice(0, hash);
  if (!path || !MD_SUFFIX.test(path)) return { kind: "other" };

  // Join the container's directory with the link, then resolve `.`/`..` by
  // hand: any `..` above the root means the link escapes the project.
  const stack: string[] = [];
  const segments = [
    ...(containerFile.includes("/")
      ? containerFile.split("/").slice(0, -1)
      : []),
    ...path.split("/"),
  ];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return { kind: "unsafe" };
      stack.pop();
      continue;
    }
    stack.push(segment);
  }

  const resolved = stack.join("/");
  if (!isSafeRelativePath(resolved)) return { kind: "unsafe" };
  return { kind: "navigate", path: resolved };
}

/**
 * Extract the project-relative path from a `file:` reference link emitted by
 * the coding agent (see FILE_REFERENCE_PROMPT in the worker). Accepts
 * `file:path`, `file://path` and a trailing `:<line>` suffix, which is
 * dropped. Returns null for anything unsafe or non-`file:`.
 */
export function parseFileReferenceHref(
  href: string | undefined,
): string | null {
  if (!href || !href.startsWith("file:")) return null;
  let path = href.slice("file:".length);
  if (path.startsWith("//")) path = path.slice(2);
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  path = path.replace(/:\d+(?:-\d+)?$/, "");
  return isSafeRelativePath(path) ? path : null;
}

/** Deep link into the artifact view. */
export function artifactViewHref(
  project: string,
  sessionId: string,
  artifact: string,
): string {
  return `/agent/code/${encodeURIComponent(project)}/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifact)}`;
}

const ARTIFACT_PATH = /^\/agent\/code\/([^/]+)\/([^/]+)\/artifacts\/([^/]+)\/?$/;
// Mirrored from coding-agent/artifacts (isSafeSegment): this module is imported by client components, while coding-agent/artifacts pulls node:fs.
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** One safe path segment: same rule as isSafeSegment, mirrored here. */
function isSafeArtifactSegment(segment: string): boolean {
  return SAFE_SEGMENT.test(segment) && !segment.includes("..");
}

/**
 * Extract the artifact name from an artifact view path (or an absolute URL
 * pointing at one). Returns null for anything that is not a safe artifact
 * path. Absolutise against a same-origin base first when the href is absolute.
 */
export function parseArtifactHref(href: string | undefined): string | null {
  if (!href) return null;
  let path = href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    path = url.pathname;
  }
  const match = path.match(ARTIFACT_PATH);
  if (!match) return null;
  let project: string;
  let sessionId: string;
  let artifact: string;
  try {
    project = decodeURIComponent(match[1]);
    sessionId = decodeURIComponent(match[2]);
    artifact = decodeURIComponent(match[3]);
  } catch {
    return null;
  }
  if (
    !isSafeArtifactSegment(project) ||
    !isSafeArtifactSegment(sessionId) ||
    !isSafeArtifactSegment(artifact)
  ) {
    return null;
  }
  return artifact;
}
