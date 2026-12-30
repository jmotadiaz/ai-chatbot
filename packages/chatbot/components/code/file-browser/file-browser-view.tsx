"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, FolderOpen, GitBranch, ListX } from "lucide-react";
import type { CommentThread } from "coding-agent/protocol";
import { Breadcrumbs } from "./breadcrumbs";
import { DiffCodeView } from "./diff-code-view";
import { FileBrowserEmptyState } from "./empty-states";
import { FileCodeView } from "./file-code-view";
import { FileList } from "./file-list";
import { FileListItem } from "./file-list-item";
import { ScopeTabs } from "./scope-tabs";
import type {
  ChangedFileMeta,
  ChangesResult,
  FileBrowserScope,
  FileEntry,
} from "@/lib/features/code/file-browser/types";
import {
  fetchChanges,
  fetchDir,
} from "@/lib/features/code/file-browser/file-browser-fetchers";
import {
  breadcrumbsForLocation,
  dirViewHref,
  dirname,
  diffViewHref,
  fileBrowserLocationHref,
  fileBrowserSearchNeedsCanonicalization,
  fileViewHref,
  type FileBrowserLocation,
} from "@/lib/features/code/file-browser/file-links";
import { useFileBrowserLocation } from "@/lib/features/code/hooks/use-file-browser-location";
import { useCodingAgentSessionIds } from "@/components/code/session-ids-context";
import { usePendingComments } from "@/components/code/comments/pending-comments-provider";
import { buttonVariants } from "@/components/ui/button";

const NO_THREADS: readonly CommentThread[] = [];
const NO_TURN_THREAD_IDS: readonly string[] = [];

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

interface ChangedFileListProps {
  files: ChangedFileMeta[];
  commentCounts: ReadonlyMap<string, number>;
  project: string;
  sessionId: string;
}

const ChangedFileList: React.FC<ChangedFileListProps> = ({
  files,
  commentCounts,
  project,
  sessionId,
}) => (
  <FileList>
    {files.map((file) => (
      <FileListItem
        key={file.path}
        title={basename(file.path)}
        subtitle={dirname(file.path) || undefined}
        badge={file.status}
        commentCount={commentCounts.get(file.path) ?? 0}
        disabled={file.status === "deleted" && file.diff === null}
        href={diffViewHref(project, sessionId, file.path)}
      />
    ))}
  </FileList>
);

export interface FileBrowserViewProps {
  /** Normalized location the server render derived from `searchParams`. */
  initialLocation?: FileBrowserLocation;
  /** Comment Threads hydrated by the server render (empty when unavailable). */
  initialCommentThreads?: readonly CommentThread[];
  /** Whether the session has a Turn running right now (snapshot.running). */
  initialRunning?: boolean;
  /** Thread ids included in that running Turn. */
  initialActiveTurnThreadIds?: readonly string[];
}

export const FileBrowserView: React.FC<FileBrowserViewProps> = ({
  initialLocation,
  initialCommentThreads = NO_THREADS,
  initialRunning = false,
  initialActiveTurnThreadIds = NO_TURN_THREAD_IDS,
}) => {
  const sessionIds = useCodingAgentSessionIds();
  const project = sessionIds?.project ?? null;
  const sessionId = sessionIds?.sessionId ?? null;
  const router = useRouter();
  const searchParams = useSearchParams();
  const { comments: pendingComments, countByFile } = usePendingComments();

  const [commentThreads, setCommentThreads] =
    useState<readonly CommentThread[]>(initialCommentThreads);
  const [resolveError, setResolveError] = useState<string | null>(null);

  // Server refreshes (router.refresh) deliver a new snapshot array; propagate
  // it so resolved/reopened threads stay in sync without remounting the view.
  useEffect(() => {
    setCommentThreads(initialCommentThreads);
  }, [initialCommentThreads]);

  const handleResolveThread = useCallback(
    async (threadId: string, resolved: boolean) => {
      if (!sessionId) return;
      try {
        const response = await fetch(
          `/api/agent/code/sessions/${encodeURIComponent(sessionId)}/comment-threads/${encodeURIComponent(threadId)}/resolve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resolved }),
          },
        );
        if (!response.ok) {
          setResolveError(
            response.status === 409
              ? "Cannot resolve thread while the agent is running a turn. Try again after the turn finishes."
              : "Could not update the comment thread. Try again.",
          );
          return;
        }
        setResolveError(null);
        setCommentThreads((current) =>
          current.map((thread) =>
            thread.id === threadId ? { ...thread, resolved } : thread,
          ),
        );
        // Bust the App Router cache so navigating back to chat mounts the
        // store with the fresh snapshot instead of a stale server payload.
        router.refresh();
      } catch {
        setResolveError("Could not update the comment thread. Try again.");
      }
    },
    [router, sessionId],
  );

  const dismissResolveError = useCallback(() => setResolveError(null), []);

  // Open Threads per file plus new pending drafts (`countByFile` already
  // excludes reply drafts to open threads, so nothing is double-counted).
  const commentCountByFile = useMemo(() => {
    const counts = new Map<string, number>();
    for (const thread of commentThreads) {
      if (thread.resolved || thread.anchor.kind !== "file") continue;
      counts.set(
        thread.anchor.path,
        (counts.get(thread.anchor.path) ?? 0) + 1,
      );
    }
    for (const [file, count] of countByFile) {
      counts.set(file, (counts.get(file) ?? 0) + count);
    }
    return counts;
  }, [commentThreads, countByFile]);

  const location = useFileBrowserLocation(initialLocation);
  const scope = location.scope;
  const dirPath = location.dir;
  const activeFile = location.file;

  const [changes, setChanges] = useState<ChangesResult | null>(null);
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  // Canonicalize invalid or redundant query params without pushing a history
  // entry. Valid params in a different order and bare `/files` need no replace.
  useEffect(() => {
    if (!project || !sessionId) return;
    if (!fileBrowserSearchNeedsCanonicalization(searchParams)) return;
    router.replace(fileBrowserLocationHref(project, sessionId, location));
  }, [location, project, router, searchParams, sessionId]);

  // Fresh git state on every mount.
  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    setChanges(null);
    fetchChanges(project)
      .then((result) => {
        if (!cancelled) setChanges(result);
      })
      .catch(() => {
        if (!cancelled) setChanges({ isGitRepo: false, files: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  useEffect(() => {
    if (!project || scope !== "tree") return;
    let cancelled = false;
    setEntries(null);
    setListError(null);
    fetchDir(project, dirPath)
      .then((result) => {
        if (!cancelled) setEntries(result);
      })
      .catch((err: Error) => {
        if (!cancelled) setListError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, dirPath, project]);

  const changesByPath = useMemo(
    () => new Map((changes?.files ?? []).map((f) => [f.path, f])),
    [changes],
  );

  // Statuses are per file (`-uall`), so folders no longer carry their own
  // record. Keep the "new" badge on folders that hold untracked files, as
  // they did when git collapsed them into a single directory record.
  const untrackedDirs = useMemo(() => {
    const dirs = new Set<string>();
    for (const file of changes?.files ?? []) {
      if (file.status !== "untracked") continue;
      const idx = file.path.lastIndexOf("/");
      if (idx > 0) dirs.add(file.path.slice(0, idx));
    }
    return dirs;
  }, [changes]);

  if (!project || !sessionId) return null;

  const threadViewProps = {
    commentThreads,
    isRunning: initialRunning,
    activeTurnThreadIds: initialActiveTurnThreadIds,
    onResolveThread: handleResolveThread,
    resolveError,
    onDismissResolveError: dismissResolveError,
  };

  const pendingBar =
    pendingComments.length > 0 ? (
      <div
        data-testid="files-pending-bar"
        className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-3 border-t border-border bg-background/95 px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur sm:px-6"
      >
        <span className="text-sm text-muted-foreground">
          {pendingComments.length} pending{" "}
          {pendingComments.length === 1 ? "comment" : "comments"}
        </span>
        <Link
          href={`/agent/code/${encodeURIComponent(project)}/${encodeURIComponent(sessionId)}`}
          className={buttonVariants({ size: "sm" })}
        >
          Open chat
        </Link>
      </div>
    ) : null;

  const isGitRepo = changes?.isGitRepo ?? true;
  const activeRanges = activeFile
    ? (changesByPath.get(activeFile)?.changedRanges ?? [])
    : [];
  const activeDiff = activeFile
    ? (changesByPath.get(activeFile)?.diff ?? null)
    : null;

  const renderList = () => {
    if (scope === "tree") {
      if (listError) {
        return (
          <FileBrowserEmptyState
            Icon={ListX}
            title="Could not list files"
            description={listError}
          />
        );
      }
      if (entries === null) {
        return (
          <div className="py-16 text-center text-sm text-muted-foreground">
            Loading…
          </div>
        );
      }
      if (entries.length === 0) {
        return <FileBrowserEmptyState Icon={FolderOpen} title="Empty folder" />;
      }
      return (
        <FileList>
          {entries.map((entry) => (
            <FileListItem
              key={entry.path}
              title={entry.name}
              isDir={entry.kind === "dir"}
              badge={
                changesByPath.get(entry.path)?.status ??
                (entry.kind === "dir" && untrackedDirs.has(entry.path)
                  ? "untracked"
                  : undefined)
              }
              commentCount={commentCountByFile.get(entry.path) ?? 0}
              href={
                entry.kind === "dir"
                  ? dirViewHref(project, sessionId, entry.path)
                  : fileViewHref(project, sessionId, entry.path)
              }
            />
          ))}
        </FileList>
      );
    }

    // uncommitted
    if (changes === null) {
      return (
        <div className="py-16 text-center text-sm text-muted-foreground">Loading…</div>
      );
    }
    if (!changes.isGitRepo) {
      return (
        <FileBrowserEmptyState
          Icon={GitBranch}
          title="Not a git repository"
          description="This project has no git history, so uncommitted changes can't be shown."
        />
      );
    }
    if (changes.files.length === 0) {
      return (
        <FileBrowserEmptyState
          Icon={CheckCircle2}
          title="No uncommitted changes"
          description="The working tree is clean."
        />
      );
    }
    return (
      <ChangedFileList
        files={changes.files}
        commentCounts={commentCountByFile}
        project={project}
        sessionId={sessionId}
      />
    );
  };

  if (activeFile) {
    return (
      <>
        <div data-testid="file-browser-view" className="h-full">
          {scope === "uncommitted" && activeDiff ? (
            <DiffCodeView
              key={activeFile}
              path={activeFile}
              diff={activeDiff}
              project={project}
              sessionId={sessionId}
              {...threadViewProps}
            />
          ) : (
            <FileCodeView
              key={activeFile}
              path={activeFile}
              changedRanges={activeRanges}
              project={project}
              sessionId={sessionId}
              focusLine={location.line ?? null}
              {...threadViewProps}
            />
          )}
        </div>
        {pendingBar}
      </>
    );
  }

  return (
    <div
      data-testid="file-browser-view"
      className="h-full overflow-y-auto scrollbar-custom"
    >
      <div
        className={
          pendingComments.length > 0
            ? "mx-auto w-full max-w-212 px-4 pt-2 pb-24 sm:px-6"
            : "mx-auto w-full max-w-212 px-4 pt-2 pb-10 sm:px-6"
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <ScopeTabs
            scope={scope}
            hrefForScope={(next: FileBrowserScope) =>
              fileBrowserLocationHref(project, sessionId, {
                scope: next,
                dir: "",
                file: null,
              })
            }
            disabledScopes={isGitRepo ? [] : ["uncommitted"]}
            disabledReason="This project is not a git repository"
          />
          {scope === "tree" && dirPath && (
            <Breadcrumbs
              crumbs={breadcrumbsForLocation(project, sessionId, location)}
            />
          )}
        </div>
        {renderList()}
      </div>
      {pendingBar}
    </div>
  );
};
