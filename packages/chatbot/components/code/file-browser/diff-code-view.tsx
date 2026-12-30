"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTheme } from "next-themes";
import type { CommentThread } from "coding-agent/protocol";
import { CodeViewFrame, type LoadState } from "./code-view-frame";
import type {
  DiffLineKind,
  FileDiff,
} from "@/lib/features/code/file-browser/types";
import { fetchFile } from "@/lib/features/code/file-browser/file-browser-fetchers";
import {
  DARK_THEME,
  LIGHT_THEME,
  languageFromPath,
  tokenize,
} from "@/lib/features/code/file-browser/highlight";

export interface DiffCodeViewProps {
  path: string;
  diff: FileDiff;
  project: string;
  sessionId: string;
  commentThreads?: readonly CommentThread[];
  isRunning?: boolean;
  activeTurnThreadIds?: readonly string[];
  focusLine?: number | null;
  onResolveThread?: (threadId: string, resolved: boolean) => void;
  resolveError?: string | null;
  onDismissResolveError?: () => void;
}

interface SourceLine {
  kind: DiffLineKind;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  navigationIndex: number | null;
}

export const DiffCodeView: React.FC<DiffCodeViewProps> = ({
  path,
  diff,
  project,
  sessionId,
  commentThreads,
  isRunning,
  activeTurnThreadIds,
  focusLine,
  onResolveThread,
  resolveError,
  onDismissResolveError,
}) => {
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? DARK_THEME : LIGHT_THEME;

  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const hasFileThreads = (commentThreads ?? []).some(
    (thread) => thread.anchor.kind === "file" && thread.anchor.path === path,
  );

  const { sourceLines, navigationCount } = useMemo(() => {
    const lines: SourceLine[] = [];
    let inChange = false;
    let navigationIndex = 0;
    for (const hunk of diff.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === "context") {
          inChange = false;
          lines.push({ ...line, navigationIndex: null });
        } else if (!inChange) {
          lines.push({ ...line, navigationIndex: navigationIndex++ });
          inChange = true;
        } else {
          lines.push({ ...line, navigationIndex: null });
        }
      }
    }
    return { sourceLines: lines, navigationCount: navigationIndex };
  }, [diff]);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });

    // Markdown still needs the full source for Preview; any other file with
    // Threads needs it for anchor relocation (spec D7). Deleted, binary,
    // tooLarge or unreadable files resolve to `undefined`, which the frame
    // treats as `null` so open Threads surface as "Outdated".
    const needsFullSource = /\.(?:md|markdown)$/i.test(path) || hasFileThreads;

    if (sourceLines.length === 0 && !needsFullSource) {
      setLoad({ status: "ready", lines: [] });
      return;
    }

    const sourceContentPromise: Promise<string | undefined> = needsFullSource
      ? fetchFile(project, path)
          .then((result) =>
            result.kind === "file" ? result.content : undefined,
          )
          .catch(() => undefined)
      : Promise.resolve(undefined);

    Promise.all([
      tokenize(
        sourceLines.map((line) => line.content).join("\n"),
        languageFromPath(path),
        theme,
      ),
      sourceContentPromise,
    ])
      .then(([tokens, sourceContent]) => {
        if (cancelled) return;
        setLoad({
          status: "ready",
          sourceContent,
          lines: sourceLines.map((line, index) => ({
            id: `${index}`,
            content: line.content,
            tokens: tokens[index] ?? [],
            oldLineNumber: line.oldLineNumber,
            newLineNumber: line.newLineNumber,
            changeKind: line.kind,
            navigationIndex: line.navigationIndex,
          })),
        });
      })
      .catch((err: Error) => {
        if (!cancelled) setLoad({ status: "error", message: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [sourceLines, path, project, theme, hasFileThreads]);

  const selectorForIndex = useCallback(
    (i: number) => `[data-change-index="${i}"]`,
    [],
  );

  return (
    <CodeViewFrame
      path={path}
      load={load}
      navigationCount={navigationCount}
      selectorForIndex={selectorForIndex}
      project={project}
      sessionId={sessionId}
      commentThreads={commentThreads}
      isRunning={isRunning}
      activeTurnThreadIds={activeTurnThreadIds}
      focusLine={focusLine}
      onResolveThread={onResolveThread}
      resolveError={resolveError}
      onDismissResolveError={onDismissResolveError}
    />
  );
};
