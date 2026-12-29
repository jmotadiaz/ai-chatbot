"use client";

import * as React from "react";
import Link from "next/link";
import { FileDiff } from "lucide-react";
import { useCodingAgentSessionIds } from "./session-ids-context";
import type { GitChangeStatus } from "@/lib/features/code/file-browser/types";
import {
  diffViewHref,
  dirname,
} from "@/lib/features/code/file-browser/file-links";
import type { TurnChangedFile } from "@/lib/features/code/turn-files";

const STATUS_CLASSES: Record<GitChangeStatus, string> = {
  modified: "text-amber-600 dark:text-amber-400",
  added: "text-green-600 dark:text-green-400",
  untracked: "text-green-600 dark:text-green-400",
  deleted: "text-red-600 dark:text-red-400",
  renamed: "text-blue-600 dark:text-blue-400",
};

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

export interface TurnFilesChangedProps {
  files: readonly TurnChangedFile[];
}

/**
 * End-of-turn summary of the files the agent touched, built from the
 * worker's git-derived `coding_agent_files_changed` event. Each entry links
 * into the diff view of the file browser.
 */
export const TurnFilesChanged: React.FC<TurnFilesChangedProps> = ({ files }) => {
  const sessionIds = useCodingAgentSessionIds();

  if (files.length === 0 || !sessionIds) return null;
  const { project, sessionId } = sessionIds;

  return (
    <div
      data-testid="turn-files-changed"
      className="mb-4 overflow-hidden rounded-xl border border-border"
    >
      <div className="flex h-10 items-center gap-2 bg-card px-3.5 text-sm">
        <FileDiff className="size-4 text-muted-foreground" />
        <span className="font-medium">Files changed</span>
        <span className="text-muted-foreground">{files.length}</span>
      </div>
      <ul>
        {files.map((file) => (
          <li key={file.path}>
            <Link
              href={diffViewHref(project, sessionId, file.path)}
              title={file.path}
              className="flex h-10 items-center gap-3 border-t border-border px-3.5 text-sm transition-colors hover:bg-secondary"
            >
              <span className="flex min-w-0 flex-1 font-mono text-[13px]">
                {dirname(file.path) && (
                  <span className="truncate text-muted-foreground">
                    {dirname(file.path)}/
                  </span>
                )}
                {/* The folder gives way first: the name is what identifies it. */}
                <span className="max-w-full shrink-0 truncate">
                  {basename(file.path)}
                </span>
              </span>
              <span className={`shrink-0 text-[13px] ${STATUS_CLASSES[file.status]}`}>
                {file.status}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
};
