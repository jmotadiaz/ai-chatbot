"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  Code2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileQuestion,
  FileX,
  Send,
  X,
} from "lucide-react";
import type { ThemedToken } from "shiki";
import { MarkdownToSessionModal } from "../markdown-to-session-modal";
import { CodeViewLine } from "./code-view-line";
import { FileBrowserEmptyState } from "./empty-states";
import { CommentComposer, type CommentPopupAlign } from "./comment-composer";
import type {
  DiffLineKind,
  FileBrowserScope,
} from "@/lib/features/code/file-browser/types";
import type {
  LineRange,
  PendingComment,
} from "@/lib/features/code/pending-comments/types";
import { CommentableMarkdown } from "@/components/code/commentable-markdown";
import { usePendingComments } from "@/components/code/comments/pending-comments-provider";
import { cn } from "@/lib/utils/helpers";
import { Button } from "@/components/ui/button";

export type DisplayLine = {
  id: string;
  content: string;
  tokens: ThemedToken[];
  oldLineNumber: number | null;
  newLineNumber: number | null;
  changeKind: DiffLineKind | "unchanged";
  navigationIndex: number | null;
};

export type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "binary" }
  | { status: "tooLarge" }
  | { status: "ready"; lines: DisplayLine[]; sourceContent?: string };

type ViewMode = "raw" | "rendered";

function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path);
}

export interface CodeViewFrameProps {
  path: string;
  load: LoadState;
  navigationCount: number;
  selectorForIndex: (index: number) => string | null;
  onBack: () => void;
  project: string;
  sessionId: string;
  scope: FileBrowserScope;
}

const NO_COMMENTS: ReadonlyMap<number, PendingComment> = new Map();

export const CodeViewFrame: React.FC<CodeViewFrameProps> = ({
  path,
  load,
  navigationCount,
  selectorForIndex,
  onBack,
  project,
  sessionId,
  scope,
}) => {
  const { byFileAndStartLine, upsert, remove } = usePendingComments();
  const [sessionModalOpen, setSessionModalOpen] = useState(false);

  const [selectedAnchor, setSelectedAnchor] = useState<{
    range: LineRange;
    anchorEl: HTMLElement | null;
    align: CommentPopupAlign;
  } | null>(null);
  const selectedRange = selectedAnchor?.range ?? null;
  const selectedLine = selectedRange?.start ?? null;
  const [viewMode, setViewMode] = useState<ViewMode>(
    isMarkdownPath(path) ? "rendered" : "raw",
  );
  const [currentRangeIndex, setCurrentRangeIndex] = useState<number | null>(
    null,
  );
  const codeContainerRef = useRef<HTMLDivElement>(null);

  const scrollToRange = (index: number) => {
    const container = codeContainerRef.current;
    if (!container) return;
    const selector = selectorForIndex(index);
    if (!selector) return;
    const lineEl = container.querySelector(selector);
    if (lineEl) {
      lineEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setCurrentRangeIndex(index);
  };

  const goToNextDiff = () => {
    const nextIndex = currentRangeIndex === null ? 0 : currentRangeIndex + 1;
    if (nextIndex < navigationCount) scrollToRange(nextIndex);
  };

  const goToPrevDiff = () => {
    if (navigationCount === 0) return;
    const prevIndex =
      currentRangeIndex === null || currentRangeIndex <= 0
        ? 0
        : currentRangeIndex - 1;
    scrollToRange(prevIndex);
  };

  const commentsByLine = byFileAndStartLine.get(path) ?? NO_COMMENTS;

  // Seeds the Markdown preview's code blocks with the tokens the raw view
  // already computed, so they render immediately while the preview
  // re-highlights each fence with its own declared language.
  const tokensByLine = useMemo(() => {
    if (load.status !== "ready") return undefined;
    const map = new Map<number, ThemedToken[]>();
    for (const line of load.lines) {
      if (line.newLineNumber !== null) map.set(line.newLineNumber, line.tokens);
    }
    return map;
  }, [load]);

  const commentedStartLines = useMemo(
    () => new Set(commentsByLine.keys()),
    [commentsByLine],
  );

  const existingComment =
    selectedLine !== null ? commentsByLine.get(selectedLine) : undefined;

  const sourceTextFor = (
    range: LineRange,
    comment?: PendingComment,
  ): string => {
    if (
      comment &&
      comment.startLine === range.start &&
      comment.endLine === range.end
    ) {
      return comment.lineText;
    }
    if (load.status !== "ready") return "";
    if (load.sourceContent !== undefined) {
      return load.sourceContent
        .split("\n")
        .slice(range.start - 1, range.end)
        .join("\n");
    }
    return load.lines
      .filter(
        (line) =>
          line.newLineNumber !== null &&
          line.newLineNumber >= range.start &&
          line.newLineNumber <= range.end,
      )
      .map((line) => line.content)
      .join("\n");
  };

  const saveComment = (text: string) => {
    if (!selectedAnchor || load.status !== "ready") return;
    const { range } = selectedAnchor;
    upsert({
      id: existingComment?.id ?? crypto.randomUUID(),
      file: path,
      startLine: range.start,
      endLine: range.end,
      lineText: sourceTextFor(range, existingComment),
      text,
      createdAt: existingComment?.createdAt ?? Date.now(),
    });
    setSelectedAnchor(null);
  };

  const handleSelectRange = useCallback(
    (
      range: LineRange,
      anchorEl: HTMLElement | null,
      align: CommentPopupAlign = "bottom-right",
    ) =>
      setSelectedAnchor((current) =>
        current &&
        current.range.start === range.start &&
        current.range.end === range.end
          ? null
          : { range, anchorEl, align },
      ),
    [],
  );

  const canRenderMarkdown =
    load.status === "ready" &&
    isMarkdownPath(path) &&
    load.sourceContent !== undefined;

  // In tree scope the breadcrumbs already show the filename and provide the way
  // back (tap a folder crumb), so the primary bar only appears when there's diff
  // navigation to show. In diff scope there are no breadcrumbs, so the primary
  // bar always shows the filename, diff navigation and a close button.
  const isTree = scope === "tree";
  const showDiffNav =
    load.status === "ready" && viewMode === "raw" && navigationCount > 0;
  const showPrimaryBar = !isTree || showDiffNav;

  const renderCommentComposer = () => {
    if (!selectedAnchor) return null;
    const { range } = selectedAnchor;
    const comment = commentsByLine.get(range.start);
    return (
      <CommentComposer
        key={`${range.start}-${range.end}`}
        lineNumber={range.start}
        endLine={range.end}
        existing={comment}
        contextLabel={
          viewMode === "rendered" ? "Markdown preview" : "Source view"
        }
        sourceText={sourceTextFor(range, comment)}
        anchorEl={selectedAnchor.anchorEl}
        align={selectedAnchor.align}
        onSave={saveComment}
        onRemove={() => {
          if (comment) remove(comment.id);
          setSelectedAnchor(null);
        }}
        onCancel={() => setSelectedAnchor(null)}
      />
    );
  };

  return (
    <>
      <div className="flex h-full flex-col">
        {showPrimaryBar && (
          <header className="flex min-h-12 shrink-0 items-center gap-1 overflow-hidden border-b border-zinc-200 px-2 dark:border-zinc-800">
            {isTree ? (
              <div className="flex-1" />
            ) : (
              <span
                className="min-w-0 flex-1 truncate px-1.5 text-sm font-medium"
                title={path}
              >
                {path.split("/").pop()}
              </span>
            )}
            {showDiffNav && (
              <div className="flex shrink-0 items-center">
                <span className="mr-1 whitespace-nowrap text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {currentRangeIndex !== null ? currentRangeIndex + 1 : 0} /{" "}
                  {navigationCount}
                </span>
                <div className="flex -space-x-1">
                  <Button
                    variant="icon"
                    size="icon"
                    type="button"
                    aria-label="Previous diff"
                    disabled={
                      currentRangeIndex === null || currentRangeIndex <= 0
                    }
                    onClick={goToPrevDiff}
                  >
                    <ChevronUp size={16} />
                  </Button>
                  <Button
                    variant="icon"
                    size="icon"
                    type="button"
                    aria-label="Next diff"
                    disabled={
                      currentRangeIndex !== null &&
                      currentRangeIndex >= navigationCount - 1
                    }
                    onClick={goToNextDiff}
                  >
                    <ChevronDown size={16} />
                  </Button>
                </div>
              </div>
            )}
            {!isTree && (
              <Button
                variant="icon"
                size="icon"
                type="button"
                aria-label="Close file"
                onClick={onBack}
                className="ml-1 shrink-0"
              >
                <X size={20} />
              </Button>
            )}
          </header>
        )}

        {/* The body is a positioning context so the markdown Raw/Preview toggle
            can float over the content (transparent, no solid bar) at the
            top-right, in the same spot for both the diff and file views. */}
        <div className="relative flex-1 overflow-hidden">
          {canRenderMarkdown && (
            <div className="absolute right-2 top-2 z-10 flex items-center gap-1">
              <Button
                variant="icon"
                size="icon"
                type="button"
                aria-label="Raw"
                aria-pressed={viewMode === "raw"}
                onClick={() => {
                  setSelectedAnchor(null);
                  setViewMode("raw");
                }}
                className={cn(
                  "p-2.5 shadow-sm",
                  viewMode === "raw"
                    ? "bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100"
                    : "bg-zinc-100 text-zinc-500 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700",
                )}
              >
                <Code2 size={16} />
              </Button>
              <Button
                variant="icon"
                size="icon"
                type="button"
                aria-label="Preview"
                aria-pressed={viewMode === "rendered"}
                onClick={() => {
                  setSelectedAnchor(null);
                  setViewMode("rendered");
                }}
                className={cn(
                  "p-2.5 shadow-sm",
                  viewMode === "rendered"
                    ? "bg-zinc-200 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100"
                    : "bg-zinc-100 text-zinc-500 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700",
                )}
              >
                <Eye size={16} />
              </Button>
            </div>
          )}

          {canRenderMarkdown && (
            <div className="absolute bottom-2 right-2 z-10">
              <Button
                variant="icon"
                size="icon"
                type="button"
                aria-label="Open markdown in a new coding agent session"
                title="Open markdown in a new coding agent session"
                onClick={() => setSessionModalOpen(true)}
                className="bg-zinc-100 p-2.5 text-zinc-500 shadow-sm hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700"
              >
                <Send size={16} />
              </Button>
            </div>
          )}

          {load.status === "loading" && (
            <div className="flex h-full items-center justify-center text-sm text-zinc-400">
              Loading…
            </div>
          )}
          {load.status === "error" && (
            <FileBrowserEmptyState
              Icon={FileX}
              title="Could not open file"
              description={load.message}
            />
          )}
          {load.status === "binary" && (
            <FileBrowserEmptyState
              Icon={FileQuestion}
              title="Binary file"
              description="This file can't be shown here."
            />
          )}
          {load.status === "tooLarge" && (
            <FileBrowserEmptyState
              Icon={FileX}
              title="File too large"
              description="Files over 1 MB can't be shown here."
            />
          )}

          {load.status === "ready" && (
            <div
              ref={codeContainerRef}
              className={cn("h-full overflow-auto overscroll-contain py-2")}
            >
              {canRenderMarkdown && viewMode === "rendered" ? (
                <CommentableMarkdown
                  content={load.sourceContent ?? ""}
                  commentedStartLines={commentedStartLines}
                  selectedLine={selectedLine}
                  onSelectRange={handleSelectRange}
                  showCodeLineNumbers
                  noteLinkBasePath={path}
                  tokensByLine={tokensByLine}
                  className="mx-auto w-full max-w-4xl space-y-3 px-6 py-5"
                />
              ) : (
                load.lines.map((line) => {
                  const lineNumber = line.newLineNumber;
                  return (
                    <div
                      key={line.id}
                      data-line-number={lineNumber ?? undefined}
                      data-change-index={line.navigationIndex ?? undefined}
                    >
                      <CodeViewLine
                        oldLineNumber={line.oldLineNumber}
                        newLineNumber={line.newLineNumber}
                        tokens={line.tokens}
                        changeKind={line.changeKind}
                        hasComment={
                          lineNumber !== null && commentsByLine.has(lineNumber)
                        }
                        isSelected={selectedLine === lineNumber}
                        onSelect={(selected, anchorEl) =>
                          handleSelectRange(
                            { start: selected, end: selected },
                            anchorEl ?? null,
                            "bottom-right",
                          )
                        }
                      />
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
      {renderCommentComposer()}
      {sessionModalOpen && load.status === "ready" && (
        <MarkdownToSessionModal
          path={path}
          content={load.sourceContent ?? ""}
          project={project}
          sessionId={sessionId}
          onClose={() => setSessionModalOpen(false)}
        />
      )}
    </>
  );
};
