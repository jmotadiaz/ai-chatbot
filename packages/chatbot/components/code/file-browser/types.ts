import type {
  LineRange,
  PendingComment,
} from "@/lib/features/code/pending-comments/types";

export type {
  FilePendingComment,
  LineRange,
  PendingComment,
  ResponsePendingComment,
} from "@/lib/features/code/pending-comments/types";
export { isResponseComment } from "@/lib/features/code/pending-comments/types";

export type FileBrowserScope = "uncommitted" | "tree";

export type GitChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface FileEntry {
  name: string;
  path: string; // POSIX relative path from project root
  kind: "dir" | "file";
}

export type DiffLineKind = "context" | "added" | "deleted";

export interface DiffLine {
  kind: DiffLineKind;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface FileDiff {
  hunks: DiffHunk[];
}

export interface ChangedFileMeta {
  path: string; // POSIX relative path from project root
  status: GitChangeStatus;
  /** Changed line ranges in the new version of the file. Empty for untracked/deleted. */
  changedRanges: LineRange[];
  /** Unified diff for tracked files, including deleted lines when available. */
  diff: FileDiff | null;
}

export type FileContentResult =
  | { kind: "dir"; entries: FileEntry[] }
  | { kind: "file"; content: string; language: string }
  | { kind: "binary" }
  | { kind: "tooLarge"; size: number };

export interface ChangesResult {
  isGitRepo: boolean;
  files: ChangedFileMeta[];
}

export interface FileBrowserState {
  scope: FileBrowserScope;
  pathStack: string[]; // breadcrumb segments, [] = project root
  activeFile: string | null; // file open in the code view
  pendingComments: PendingComment[]; // survives closing the overlay and switching scope
}

