export type {
  ChangedFileMeta,
  ChangesResult,
  DiffHunk,
  DiffLine,
  DiffLineKind,
  FileBrowserScope,
  FileContentResult,
  FileDiff,
  FileEntry,
  GitChangeStatus,
} from "@/lib/features/code/file-browser/types";

export type {
  FilePendingComment,
  LineRange,
  PendingComment,
  ResponsePendingComment,
} from "@/lib/features/code/pending-comments/types";
export { isResponseComment } from "@/lib/features/code/pending-comments/types";
