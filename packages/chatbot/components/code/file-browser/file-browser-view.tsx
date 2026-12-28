"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, FolderOpen, GitBranch, ListX } from "lucide-react";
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
  parseFileBrowserLocation,
  type FileBrowserLocation,
} from "@/lib/features/code/file-browser/file-links";
import { useCodingAgentSessionIds } from "@/components/code/session-ids-context";
import { usePendingComments } from "@/components/code/comments/pending-comments-provider";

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
}

export const FileBrowserView: React.FC<FileBrowserViewProps> = ({
  initialLocation,
}) => {
  const sessionIds = useCodingAgentSessionIds();
  const project = sessionIds?.project ?? null;
  const sessionId = sessionIds?.sessionId ?? null;
  const router = useRouter();
  const searchParams = useSearchParams();
  const { countByFile } = usePendingComments();

  const location = useMemo(() => {
    // The RSC-parsed location is only a consistent SSR fallback while
    // `useSearchParams()` has no entries; once params arrive both renders use
    // the same parser and cannot diverge.
    if (Array.from(searchParams.keys()).length === 0 && initialLocation) {
      return initialLocation;
    }
    return parseFileBrowserLocation(searchParams);
  }, [initialLocation, searchParams]);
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

  const isGitRepo = changes?.isGitRepo ?? true;
  const activeRanges = activeFile
    ? (changesByPath.get(activeFile)?.changedRanges ?? [])
    : [];
  const activeDiff = activeFile
    ? (changesByPath.get(activeFile)?.diff ?? null)
    : null;

  const closeFile = () => {
    if (scope === "uncommitted") {
      router.push(
        fileBrowserLocationHref(project, sessionId, {
          scope: "uncommitted",
          dir: "",
          file: null,
        }),
      );
      return;
    }
    router.push(
      dirViewHref(
        project,
        sessionId,
        activeFile ? dirname(activeFile) : dirPath,
      ),
    );
  };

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
          <div className="py-16 text-center text-sm text-zinc-400">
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
              commentCount={countByFile.get(entry.path) ?? 0}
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
        <div className="py-16 text-center text-sm text-zinc-400">Loading…</div>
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
        commentCounts={countByFile}
        project={project}
        sessionId={sessionId}
      />
    );
  };

  return (
    <div
      data-testid="file-browser-view"
      className="flex h-full flex-col bg-(--background)"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 p-2">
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
      </div>

      {scope === "tree" && (
        <Breadcrumbs
          crumbs={breadcrumbsForLocation(project, sessionId, location)}
          activeFileName={activeFile ? basename(activeFile) : null}
        />
      )}

      <div className="relative flex-1 overflow-hidden">
        <div className="h-full overflow-y-auto">{renderList()}</div>
        {activeFile &&
          (scope === "uncommitted" && activeDiff ? (
            <div className="absolute inset-0 z-10 bg-(--background)">
              <DiffCodeView
                key={activeFile}
                path={activeFile}
                diff={activeDiff}
                project={project}
                sessionId={sessionId}
                scope={scope}
                onBack={closeFile}
              />
            </div>
          ) : (
            <div className="absolute inset-0 z-10 bg-(--background)">
              <FileCodeView
                key={activeFile}
                path={activeFile}
                changedRanges={activeRanges}
                project={project}
                sessionId={sessionId}
                scope={scope}
                onBack={closeFile}
              />
            </div>
          ))}
      </div>
    </div>
  );
};
