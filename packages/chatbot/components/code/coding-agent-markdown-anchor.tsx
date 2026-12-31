"use client";

import {
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { Check, ChevronDown, Copy, FileText } from "lucide-react";
import Link from "next/link";
import { useCodingAgentSessionIds } from "./session-ids-context";
import {
  artifactViewHref,
  fileViewHref,
  parseArtifactHref,
  parseFileReferenceHref,
  resolveNoteLink,
} from "@/lib/features/code/file-browser/file-links";

/**
 * Project-relative path of the file whose rendered Markdown the anchors live
 * in. Note Links resolve against it, so only Markdown rendered by the file
 * browser's preview carries it — chat messages stay without it and keep their
 * current (external) link behaviour.
 */
const NoteLinkOriginContext = createContext<string | null>(null);

export const NoteLinkOriginProvider: React.FC<{
  path: string;
  children: React.ReactNode;
}> = ({ path, children }) => (
  <NoteLinkOriginContext.Provider value={path}>
    {children}
  </NoteLinkOriginContext.Provider>
);

export type CodingAgentMarkdownAnchorProps = ComponentPropsWithoutRef<"a"> & {
  node?: unknown;
};

/** Text content of a rendered Markdown label, for sniffing a `:<line>` suffix. */
function reactNodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(reactNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return reactNodeText(node.props.children);
  }
  return "";
}

/** Trailing `:<line>` / `:<start>-<end>` suffix of an href or label, if any. */
function trailingLineSuffix(
  text: string,
): { suffix: string; line: number } | null {
  const match = text.match(/:(\d+)(?:-\d+)?$/);
  if (!match) return null;
  const line = Number(match[1]);
  return line > 0 ? { suffix: match[0], line } : null;
}

function fileNameOf(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * A `file:` reference as a split chip: the file name navigates in one tap,
 * while the chevron expands the full path (copyable) without navigating — so
 * long routes stay out of the paragraph instead of breaking it into blocks.
 * A custom Markdown label is kept as-is; only a label that is the path
 * itself collapses to the file name.
 */
const FileReferenceLink: React.FC<{
  path: string;
  /** Path plus line suffix, e.g. `src/a.ts:42`; shown in the expanded detail. */
  fullPath: string;
  href: string;
  lineSuffix: string | null;
  isPathLabel: boolean;
  children: ReactNode;
}> = ({ path, fullPath, href, lineSuffix, isPathLabel, children }) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const detailId = useId();
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const fileName = fileNameOf(path);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullPath);
    } catch {
      return; // The detail still shows the path for manual copying.
    }
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  return (
    <span>
      <span className="inline-flex max-w-full items-stretch rounded-full border border-border bg-secondary align-baseline">
        <Link
          href={href}
          data-testid="agent-file-link"
          title={fullPath}
          aria-label={`Abrir ${fullPath}`}
          className="inline-flex min-w-0 items-center gap-1 px-2 py-1 font-mono text-[0.9em] font-medium text-primary no-underline hover:underline"
        >
          <FileText className="size-3 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">
            {isPathLabel ? fileName : children}
            {isPathLabel && lineSuffix ? (
              <span className="text-muted-foreground">{lineSuffix}</span>
            ) : null}
          </span>
        </Link>
        <button
          type="button"
          data-testid="agent-file-link-expand"
          aria-expanded={expanded}
          aria-controls={detailId}
          aria-label={
            expanded
              ? `Ocultar ruta completa de ${fileName}`
              : `Mostrar ruta completa de ${fileName}`
          }
          onClick={() => setExpanded((value) => !value)}
          className="flex w-7 shrink-0 items-center justify-center border-l border-border text-muted-foreground hover:text-foreground"
        >
          <ChevronDown
            className={`size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </button>
      </span>
      {expanded ? (
        <span
          id={detailId}
          data-testid="agent-file-link-detail"
          className="mt-1.5 block max-w-full rounded-r-lg border-l-2 border-muted-foreground/50 bg-muted px-2.5 py-2"
        >
          <span className="wrap-anywhere block font-mono text-[0.8em]">
            {fullPath}
          </span>
          <button
            type="button"
            data-testid="agent-file-link-copy"
            onClick={handleCopy}
            className="mt-1 inline-flex min-h-11 items-center gap-1.5 text-[0.85em] font-medium text-primary underline underline-offset-4"
          >
            {copied ? (
              <Check className="size-3.5" />
            ) : (
              <Copy className="size-3.5" />
            )}
            {copied ? "Copiado" : "Copiar ruta"}
          </button>
        </span>
      ) : null}
    </span>
  );
};

/**
 * Turns the coding agent's `file:` Markdown references and the vault's Note
 * Links into file-browser navigation. Regular links remain external and
 * unsafe note paths become text.
 */
export const CodingAgentMarkdownAnchor: React.FC<
  CodingAgentMarkdownAnchorProps
> = ({ href, children, node: _node, ...rest }) => {
  const sessionIds = useCodingAgentSessionIds();
  const containerFile = useContext(NoteLinkOriginContext);

  if (href?.startsWith("file:")) {
    const path = parseFileReferenceHref(href);
    if (!path || !sessionIds) return <span>{children}</span>;

    const labelText = reactNodeText(children).trim();
    const labelLine = labelText.startsWith(path)
      ? trailingLineSuffix(labelText.slice(path.length))
      : null;
    const line = trailingLineSuffix(href) ?? labelLine;
    const lineSuffix = line?.suffix ?? null;
    const isPathLabel =
      labelText === path ||
      (labelLine !== null && labelText === `${path}${labelLine.suffix}`);

    return (
      <FileReferenceLink
        path={path}
        fullPath={lineSuffix ? `${path}${lineSuffix}` : path}
        href={fileViewHref(
          sessionIds.project,
          sessionIds.sessionId,
          path,
          line?.line,
        )}
        lineSuffix={lineSuffix}
        isPathLabel={isPathLabel}
      >
        {children}
      </FileReferenceLink>
    );
  }

  const artifactName = parseArtifactHref(href);
  if (artifactName) {
    if (!sessionIds) return <span>{children}</span>;
    return (
      <Link
        href={artifactViewHref(
          sessionIds.project,
          sessionIds.sessionId,
          artifactName,
        )}
        data-testid="agent-artifact-link"
        className="wrap-anywhere font-medium text-primary underline"
      >
        {children}
      </Link>
    );
  }

  if (containerFile) {
    const resolution = resolveNoteLink(href, containerFile);
    if (resolution.kind === "navigate") {
      if (!sessionIds) return <span className="wrap-anywhere">{children}</span>;
      return (
        <Link
          href={fileViewHref(
            sessionIds.project,
            sessionIds.sessionId,
            resolution.path,
          )}
          data-testid="agent-note-link"
          className="wrap-anywhere font-medium text-primary underline"
        >
          {children}
        </Link>
      );
    }
    if (resolution.kind === "unsafe") {
      return <span className="wrap-anywhere">{children}</span>;
    }
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="wrap-anywhere font-medium text-primary underline"
      {...rest}
    >
      {children}
    </a>
  );
};
