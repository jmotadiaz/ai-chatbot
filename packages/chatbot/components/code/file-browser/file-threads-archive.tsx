"use client";

import Link from "next/link";
import type { CommentThread } from "coding-agent/protocol";
import { ThreadConversation } from "./comment-thread-panel";
import type { CommentAnchorRelocation } from "@/lib/features/code/comment-threads/relocate-anchor";
import { fileViewHref } from "@/lib/features/code/file-browser/file-links";
import { cn } from "@/lib/utils/helpers";

export interface ThreadArchiveEntry {
  thread: CommentThread;
  relocation: CommentAnchorRelocation;
}

export interface FileThreadsArchiveProps {
  path: string;
  project: string;
  sessionId: string;
  outdated: readonly ThreadArchiveEntry[];
  outsideDiff: readonly ThreadArchiveEntry[];
  resolved: readonly ThreadArchiveEntry[];
  isRunning: boolean;
  activeTurnThreadIds: readonly string[];
  onResolveThread?: (threadId: string, resolved: boolean) => void;
}

function excerptPreview(thread: CommentThread): string {
  return thread.anchor.excerpt.split("\n")[0]?.trim() ?? "";
}

function lineLabel(relocation: CommentAnchorRelocation): string | null {
  if (relocation.status !== "anchored") return null;
  return relocation.startLine === relocation.endLine
    ? `L${relocation.startLine}`
    : `L${relocation.startLine}–${relocation.endLine}`;
}

interface ArchiveItemProps {
  entry: ThreadArchiveEntry;
  label: string;
  tone: "outdated" | "outside-diff" | "resolved";
  fullFileLink?: string;
  isRunning: boolean;
  activeTurnThreadIds: readonly string[];
  onResolveThread?: (threadId: string, resolved: boolean) => void;
}

const ArchiveItem: React.FC<ArchiveItemProps> = ({
  entry,
  label,
  tone,
  fullFileLink,
  isRunning,
  activeTurnThreadIds,
  onResolveThread,
}) => {
  const preview = excerptPreview(entry.thread);
  return (
    <div className="rounded-lg border border-border bg-background/60">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <details
          className="min-w-0 flex-1"
          data-testid="file-thread-archive-item"
        >
          <summary className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
            <span
              className={cn(
                "shrink-0 font-medium",
                tone === "outdated" && "text-amber-700 dark:text-amber-400",
                tone === "outside-diff" &&
                  "text-blue-700 dark:text-blue-300",
                tone === "resolved" && "text-muted-foreground",
              )}
            >
              {label}
            </span>
            {preview && (
              <span className="min-w-0 truncate font-mono text-[11px]">
                {preview}
              </span>
            )}
          </summary>
          <div className="border-t border-border pt-2.5 pr-1 pb-2 pl-1">
            <ThreadConversation
              thread={entry.thread}
              isRunning={isRunning}
              activeTurnThreadIds={activeTurnThreadIds}
              onResolveThread={onResolveThread}
            />
          </div>
        </details>
        {fullFileLink && (
          <Link
            href={fullFileLink}
            className="shrink-0 text-xs font-medium text-blue-700 hover:underline dark:text-blue-300"
          >
            View full file
          </Link>
        )}
      </div>
    </div>
  );
};

interface ArchiveGroupProps {
  name: string;
  title: string;
  count: number;
  children: React.ReactNode;
}

const ArchiveGroup: React.FC<ArchiveGroupProps> = ({
  name,
  title,
  count,
  children,
}) => (
  <details
    data-testid={`file-threads-group-${name}`}
    className="group rounded-xl border border-border bg-secondary/30"
  >
    <summary className="cursor-pointer px-3 py-1.5 text-xs font-medium text-muted-foreground select-none">
      {title} ({count})
    </summary>
    <div className="space-y-1.5 border-t border-border px-2 py-2">
      {children}
    </div>
  </details>
);

export const FileThreadsArchive: React.FC<FileThreadsArchiveProps> = ({
  path,
  project,
  sessionId,
  outdated,
  outsideDiff,
  resolved,
  isRunning,
  activeTurnThreadIds,
  onResolveThread,
}) => {
  if (outdated.length === 0 && outsideDiff.length === 0 && resolved.length === 0) {
    return null;
  }
  const fullFileHref = fileViewHref(project, sessionId, path);

  return (
    <section
      data-testid="file-threads-archive"
      aria-label="Comment threads in this file"
      className="mx-auto w-full max-w-212 shrink-0 space-y-1.5 px-4 pb-2 sm:px-6"
    >
      {outdated.length > 0 && (
        <ArchiveGroup name="outdated" title="Outdated" count={outdated.length}>
          {outdated.map((entry) => (
            <ArchiveItem
              key={entry.thread.id}
              entry={entry}
              label="Outdated"
              tone="outdated"
              isRunning={isRunning}
              activeTurnThreadIds={activeTurnThreadIds}
              onResolveThread={onResolveThread}
            />
          ))}
        </ArchiveGroup>
      )}
      {outsideDiff.length > 0 && (
        <ArchiveGroup
          name="outside-diff"
          title="Outside diff"
          count={outsideDiff.length}
        >
          {outsideDiff.map((entry) => {
            const line = lineLabel(entry.relocation);
            return (
              <ArchiveItem
                key={entry.thread.id}
                entry={entry}
                label={line ? `Outside diff · ${line}` : "Outside diff"}
                tone="outside-diff"
                fullFileLink={fullFileHref}
                isRunning={isRunning}
                activeTurnThreadIds={activeTurnThreadIds}
                onResolveThread={onResolveThread}
              />
            );
          })}
        </ArchiveGroup>
      )}
      {resolved.length > 0 && (
        <ArchiveGroup name="resolved" title="Resolved" count={resolved.length}>
          {resolved.map((entry) => {
            const line = lineLabel(entry.relocation);
            return (
              <ArchiveItem
                key={entry.thread.id}
                entry={entry}
                label={line ? `Resolved · ${line}` : "Resolved"}
                tone="resolved"
                isRunning={isRunning}
                activeTurnThreadIds={activeTurnThreadIds}
                onResolveThread={onResolveThread}
              />
            );
          })}
        </ArchiveGroup>
      )}
    </section>
  );
};
