"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileQuestion,
  FileX,
  Send,
} from "lucide-react";
import type { ThemedToken } from "shiki";
import { MarkdownToSessionModal } from "../markdown-to-session-modal";
import { CodeViewLine } from "./code-view-line";
import { FileBrowserEmptyState } from "./empty-states";
import { CommentComposer, type CommentPopupAlign } from "./comment-composer";
import type { DiffLineKind } from "@/lib/features/code/file-browser/types";
import type {
  LineRange,
  PendingComment,
} from "@/lib/features/code/pending-comments/types";
import { CommentableMarkdown } from "@/components/code/commentable-markdown";
import { usePendingComments } from "@/components/code/comments/pending-comments-provider";
import { cn } from "@/lib/utils/helpers";
import { Button } from "@/components/ui/button";
import {
  segmentedListClass,
  segmentedTabClass,
} from "@/components/ui/segmented";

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

const VIEW_MODES: { id: ViewMode; label: string }[] = [
  { id: "rendered", label: "Preview" },
  { id: "raw", label: "Raw" },
];

function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path);
}

export interface CodeViewFrameProps {
  path: string;
  load: LoadState;
  navigationCount: number;
  selectorForIndex: (index: number) => string | null;
  project: string;
  sessionId: string;
}

const NO_COMMENTS: ReadonlyMap<number, PendingComment> = new Map();

export const CodeViewFrame: React.FC<CodeViewFrameProps> = ({
  path,
  load,
  navigationCount,
  selectorForIndex,
  project,
  sessionId,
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

  const showDiffNav =
    load.status === "ready" && viewMode === "raw" && navigationCount > 0;

  const selectViewMode = (mode: ViewMode) => {
    setSelectedAnchor(null);
    setViewMode(mode);
  };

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
        {(canRenderMarkdown || showDiffNav) && (
          <div className="mx-auto flex w-full max-w-212 shrink-0 items-center justify-between gap-3 px-4 pt-2 pb-3 sm:px-6">
            {canRenderMarkdown ? (
              <div
                role="tablist"
                aria-label="View mode"
                className={segmentedListClass}
              >
                {VIEW_MODES.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={viewMode === id}
                    onClick={() => selectViewMode(id)}
                    className={segmentedTabClass(viewMode === id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : (
              <span />
            )}
            <div className="flex shrink-0 items-center gap-2">
              {showDiffNav && (
                <div className="flex items-center">
                  <span className="mr-1 text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">
                    {currentRangeIndex !== null ? currentRangeIndex + 1 : 0} /{" "}
                    {navigationCount}
                  </span>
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
                    <ChevronUp />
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
                    <ChevronDown />
                  </Button>
                </div>
              )}
              {canRenderMarkdown && (
                <Button
                  variant="icon"
                  type="button"
                  aria-label="Open markdown in a new coding agent session"
                  title="Open markdown in a new coding agent session"
                  onClick={() => setSessionModalOpen(true)}
                  className="-mr-2.5 px-2.5 font-normal"
                >
                  <Send />
                  <span className={cn(showDiffNav && "max-sm:hidden")}>
                    New session
                  </span>
                </Button>
              )}
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1">
          {load.status === "loading" && (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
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

          {load.status === "ready" &&
            (canRenderMarkdown && viewMode === "rendered" ? (
              <div
                ref={codeContainerRef}
                className="h-full overflow-auto overscroll-contain scrollbar-custom"
              >
                <CommentableMarkdown
                  content={load.sourceContent ?? ""}
                  commentedStartLines={commentedStartLines}
                  selectedLine={selectedLine}
                  onSelectRange={handleSelectRange}
                  showCodeLineNumbers
                  noteLinkBasePath={path}
                  tokensByLine={tokensByLine}
                  className="mx-auto w-full max-w-212 space-y-3 px-4 pt-1 pb-10 sm:px-6"
                />
              </div>
            ) : (
              <div className="mx-auto h-full w-full max-w-212 px-4 pb-4 sm:px-6">
                <div
                  ref={codeContainerRef}
                  className="max-h-full overflow-auto overscroll-contain rounded-xl border border-border py-2 scrollbar-custom"
                >
                  {load.lines.map((line) => {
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
                })}
                </div>
              </div>
            ))}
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
