"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileQuestion,
  FileX,
  Send,
} from "lucide-react";
import type { ThemedToken } from "shiki";
import type { CommentThread } from "coding-agent/protocol";
import { MarkdownToSessionModal } from "../markdown-to-session-modal";
import { CodeViewLine } from "./code-view-line";
import { FileBrowserEmptyState } from "./empty-states";
import { CommentComposer, type CommentPopupAlign } from "./comment-composer";
import { CommentThreadPanel } from "./comment-thread-panel";
import {
  FileThreadsArchive,
  type ThreadArchiveEntry,
} from "./file-threads-archive";
import {
  relocateCommentAnchor,
  type CommentAnchorRelocation,
} from "@/lib/features/code/comment-threads/relocate-anchor";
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
  /** Session comment threads; file threads for `path` are projected here. */
  commentThreads?: readonly CommentThread[];
  /** Whether a Turn is currently running (disables Resolve/Reopen). */
  isRunning?: boolean;
  activeTurnThreadIds?: readonly string[];
  /** Optional 1-indexed line to scroll to once the file is ready. */
  focusLine?: number | null;
  onResolveThread?: (threadId: string, resolved: boolean) => void;
  resolveError?: string | null;
  onDismissResolveError?: () => void;
}

const NO_COMMENTS: ReadonlyMap<number, PendingComment> = new Map();
const NO_THREADS: readonly CommentThread[] = [];
const NO_TURN_THREAD_IDS: readonly string[] = [];

interface InlineOpenThread {
  thread: CommentThread;
  startLine: number;
  endLine: number;
  movedFrom?: number;
}

interface ThreadPartition {
  inlineOpen: InlineOpenThread[];
  outsideDiff: ThreadArchiveEntry[];
  outdated: ThreadArchiveEntry[];
  resolved: ThreadArchiveEntry[];
}

const EMPTY_PARTITION: ThreadPartition = {
  inlineOpen: [],
  outsideDiff: [],
  outdated: [],
  resolved: [],
};

export const CodeViewFrame: React.FC<CodeViewFrameProps> = ({
  path,
  load,
  navigationCount,
  selectorForIndex,
  project,
  sessionId,
  commentThreads = NO_THREADS,
  isRunning = false,
  activeTurnThreadIds = NO_TURN_THREAD_IDS,
  focusLine = null,
  onResolveThread,
  resolveError = null,
  onDismissResolveError,
}) => {
  const { byFileAndStartLine, upsert, remove } = usePendingComments();
  const [sessionModalOpen, setSessionModalOpen] = useState(false);

  const [selectedAnchor, setSelectedAnchor] = useState<{
    range: LineRange;
    anchorEl: HTMLElement | null;
    align: CommentPopupAlign;
  } | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [threadAnchorEl, setThreadAnchorEl] = useState<HTMLElement | null>(
    null,
  );
  const threadAnchorElRef = useRef<HTMLElement | null>(null);
  const selectedRange = selectedAnchor?.range ?? null;
  const selectedComposerLine = selectedRange?.start ?? null;
  const [viewMode, setViewMode] = useState<ViewMode>(
    isMarkdownPath(path) ? "rendered" : "raw",
  );
  const [currentRangeIndex, setCurrentRangeIndex] = useState<number | null>(
    null,
  );
  const codeContainerRef = useRef<HTMLDivElement>(null);
  const focusedLineRef = useRef<string | null>(null);

  // Deep link from a chat card's "Open file": scroll to the anchored line once
  // the file resolves, exactly once per path/line (URL stays source of truth).
  useEffect(() => {
    if (load.status !== "ready") return;
    if (focusLine === null || !Number.isInteger(focusLine) || focusLine < 1) {
      return;
    }
    const key = `${path}:${focusLine}`;
    if (focusedLineRef.current === key) return;
    const container = codeContainerRef.current;
    if (!container) return;
    const lineEl = container.querySelector<HTMLElement>(
      `[data-line-number="${focusLine}"]`,
    );
    if (!lineEl) return;
    focusedLineRef.current = key;
    lineEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
    lineEl.setAttribute("data-highlighted", "true");
    const timeout = window.setTimeout(
      () => lineEl.removeAttribute("data-highlighted"),
      1600,
    );
    return () => window.clearTimeout(timeout);
  }, [focusLine, load, path, viewMode]);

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

  const threadsLoading = load.status === "loading";
  const fullFileContent =
    load.status === "ready" ? (load.sourceContent ?? null) : null;

  const visibleNewLineNumbers = useMemo(() => {
    const set = new Set<number>();
    if (load.status !== "ready") return set;
    for (const line of load.lines) {
      if (line.newLineNumber !== null) set.add(line.newLineNumber);
    }
    return set;
  }, [load]);

  const threadPartition = useMemo<ThreadPartition>(() => {
    if (threadsLoading) return EMPTY_PARTITION;
    const inlineOpen: InlineOpenThread[] = [];
    const outsideDiff: ThreadArchiveEntry[] = [];
    const outdated: ThreadArchiveEntry[] = [];
    const resolved: ThreadArchiveEntry[] = [];
    for (const thread of commentThreads) {
      if (thread.anchor.kind !== "file" || thread.anchor.path !== path) {
        continue;
      }
      const relocation = relocateCommentAnchor(
        thread.anchor,
        fullFileContent,
      );
      if (thread.resolved) {
        resolved.push({ thread, relocation });
        continue;
      }
      if (relocation.status === "outdated") {
        outdated.push({ thread, relocation });
        continue;
      }
      let insideVisibleLines = true;
      for (
        let line = relocation.startLine;
        line <= relocation.endLine;
        line += 1
      ) {
        if (!visibleNewLineNumbers.has(line)) {
          insideVisibleLines = false;
          break;
        }
      }
      if (!insideVisibleLines) {
        outsideDiff.push({ thread, relocation });
        continue;
      }
      inlineOpen.push({
        thread,
        startLine: relocation.startLine,
        endLine: relocation.endLine,
        movedFrom: relocation.movedFrom,
      });
    }
    inlineOpen.sort((a, b) => a.startLine - b.startLine);
    return { inlineOpen, outsideDiff, outdated, resolved };
  }, [
    commentThreads,
    fullFileContent,
    path,
    threadsLoading,
    visibleNewLineNumbers,
  ]);

  const threadedLines = useMemo(() => {
    const set = new Set<number>();
    for (const entry of threadPartition.inlineOpen) {
      for (let line = entry.startLine; line <= entry.endLine; line += 1) {
        set.add(line);
      }
    }
    return set;
  }, [threadPartition]);

  const selectedThreadRecord = useMemo(() => {
    if (!selectedThreadId) return undefined;
    const inline = threadPartition.inlineOpen.find(
      (entry) => entry.thread.id === selectedThreadId,
    );
    if (inline) return inline.thread;
    return commentThreads.find(
      (thread) =>
        thread.id === selectedThreadId &&
        thread.anchor.kind === "file" &&
        thread.anchor.path === path,
    );
  }, [commentThreads, path, selectedThreadId, threadPartition]);

  const selectedThreadRelocation: CommentAnchorRelocation | null =
    selectedThreadRecord && !threadsLoading
      ? relocateCommentAnchor(selectedThreadRecord.anchor, fullFileContent)
      : null;
  const selectedThreadStartLine = selectedThreadRecord
    ? selectedThreadRelocation?.status === "anchored"
      ? selectedThreadRelocation.startLine
      : selectedThreadRecord.anchor.startLine
    : null;
  const selectedThreadEndLine = selectedThreadRecord
    ? selectedThreadRelocation?.status === "anchored"
      ? selectedThreadRelocation.endLine
      : selectedThreadRecord.anchor.endLine
    : null;

  const selectedLine =
    selectedComposerLine ??
    (selectedThreadRecord ? selectedThreadStartLine : null);
  const previewExpandedThreadLines = useMemo(() => {
    const set = new Set<number>();
    if (
      !selectedThreadRecord ||
      selectedThreadStartLine === null ||
      selectedThreadEndLine === null
    ) {
      return set;
    }
    for (
      let line = selectedThreadStartLine;
      line <= selectedThreadEndLine;
      line += 1
    ) {
      set.add(line);
    }
    return set;
  }, [selectedThreadRecord, selectedThreadStartLine, selectedThreadEndLine]);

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

  const commentedStartLines = useMemo(() => {
    const set = new Set<number>(commentsByLine.keys());
    for (const line of threadedLines) set.add(line);
    return set;
  }, [commentsByLine, threadedLines]);

  const existingComment =
    selectedComposerLine !== null
      ? commentsByLine.get(selectedComposerLine)
      : undefined;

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
    ) => {
      // Uniqueness (spec D7): any selection overlapping an open thread opens
      // that thread for replying instead of starting a second thread.
      const covered = threadPartition.inlineOpen.find(
        (entry) =>
          entry.startLine <= range.end && range.start <= entry.endLine,
      );
      if (covered) {
        setSelectedAnchor(null);
        setSelectedThreadId(covered.thread.id);
        threadAnchorElRef.current = anchorEl;
        setThreadAnchorEl(anchorEl);
        return;
      }
      setSelectedThreadId(null);
      setThreadAnchorEl(null);
      threadAnchorElRef.current = null;
      setSelectedAnchor((current) =>
        current &&
        current.range.start === range.start &&
        current.range.end === range.end
          ? null
          : { range, anchorEl, align },
      );
    },
    [threadPartition],
  );

  const closeThreadPanel = useCallback(() => {
    const anchor = threadAnchorElRef.current;
    setSelectedThreadId(null);
    setThreadAnchorEl(null);
    threadAnchorElRef.current = null;
    if (anchor && anchor.isConnected) anchor.focus();
  }, []);

  const canRenderMarkdown =
    load.status === "ready" &&
    isMarkdownPath(path) &&
    load.sourceContent !== undefined;

  const showDiffNav =
    load.status === "ready" && viewMode === "raw" && navigationCount > 0;

  const selectViewMode = (mode: ViewMode) => {
    setSelectedAnchor(null);
    setSelectedThreadId(null);
    setThreadAnchorEl(null);
    threadAnchorElRef.current = null;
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
        {resolveError && (
          <div
            role="alert"
            data-testid="comment-thread-resolve-error"
            className="mx-auto my-2 flex w-[calc(100%-2rem)] max-w-212 shrink-0 items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-foreground"
          >
            <span>{resolveError}</span>
            {onDismissResolveError && (
              <button
                type="button"
                onClick={onDismissResolveError}
                className="shrink-0 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                Dismiss
              </button>
            )}
          </div>
        )}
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

        <FileThreadsArchive
          path={path}
          project={project}
          sessionId={sessionId}
          outdated={threadPartition.outdated}
          outsideDiff={threadPartition.outsideDiff}
          resolved={threadPartition.resolved}
          isRunning={isRunning}
          activeTurnThreadIds={activeTurnThreadIds}
          onResolveThread={onResolveThread}
        />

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
                  openThreadLines={threadedLines}
                  expandedThreadLines={previewExpandedThreadLines}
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
                  const hasThread =
                    lineNumber !== null && threadedLines.has(lineNumber);
                  const hasPendingComment =
                    lineNumber !== null && commentsByLine.has(lineNumber);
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
                        hasComment={hasPendingComment || hasThread}
                        hasThread={hasThread}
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
      {selectedThreadRecord && selectedThreadStartLine !== null && (
        <CommentThreadPanel
          key={selectedThreadRecord.id}
          thread={selectedThreadRecord}
          anchorEl={threadAnchorEl}
          anchorStartLine={selectedThreadStartLine}
          anchorEndLine={selectedThreadEndLine ?? selectedThreadStartLine}
          isRunning={isRunning}
          activeTurnThreadIds={activeTurnThreadIds}
          onResolveThread={onResolveThread}
          onClose={closeThreadPanel}
        />
      )}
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
