import { EventType, type BaseEvent } from "@ag-ui/client";
import { isSafeRelativePath } from "./file-browser/file-links";
import type { GitChangeStatus } from "@/components/code/file-browser/types";

/** Mirrors FILES_CHANGED_EVENT emitted by the worker (see turn-runner). */
export const FILES_CHANGED_EVENT = "coding_agent_files_changed";

export interface TurnChangedFile {
  /** POSIX path relative to the project root. */
  path: string;
  status: GitChangeStatus;
}

/** Files-changed blocks anchored to the assistant message that closed a turn. */
export type TurnFilesMap = ReadonlyMap<string, TurnChangedFile[]>;

const VALID_STATUSES: ReadonlySet<string> = new Set([
  "modified",
  "added",
  "deleted",
  "renamed",
  "untracked",
]);

export interface FilesChangedPayload {
  /** Anchored assistant message id emitted by the worker (optional during rollout). */
  assistantMessageId?: string;
  files: TurnChangedFile[];
}

function sanitizeTurnChangedFiles(raw: unknown): TurnChangedFile[] | null {
  if (!Array.isArray(raw)) return null;
  const result: TurnChangedFile[] = [];
  for (const file of raw) {
    if (!file || typeof file !== "object") continue;
    const { path, status } = file as { path?: unknown; status?: unknown };
    if (typeof path !== "string" || !isSafeRelativePath(path)) continue;
    result.push({
      path,
      status:
        typeof status === "string" && VALID_STATUSES.has(status)
          ? (status as GitChangeStatus)
          : "modified",
    });
  }
  return result;
}

/**
 * Extract and validate the changed-file payload from a worker CUSTOM event.
 * Returns null for any other event; invalid entries are dropped.
 */
export function filesChangedFromEvent(
  event: BaseEvent,
): FilesChangedPayload | null {
  if (
    event.type !== EventType.CUSTOM ||
    (event as { name?: string }).name !== FILES_CHANGED_EVENT
  ) {
    return null;
  }
  const value = (event as { value?: unknown }).value;
  if (!value || typeof value !== "object") return null;
  const record = value as { assistantMessageId?: unknown; files?: unknown };
  const files = sanitizeTurnChangedFiles(record.files);
  if (!files) return null;
  const assistantMessageId =
    typeof record.assistantMessageId === "string" &&
    record.assistantMessageId.trim().length > 0
      ? record.assistantMessageId
      : undefined;
  return assistantMessageId ? { assistantMessageId, files } : { files };
}

/**
 * Hydrate a `TurnFilesMap` from the JSON-serializable `SessionSnapshot.turnFiles`
 * record returned by the worker. Unsafe paths and malformed entries are dropped.
 */
export function turnFilesMapFromRecord(raw: unknown): TurnFilesMap {
  const result = new Map<string, TurnChangedFile[]>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  for (const [messageId, rawFiles] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (messageId.trim().length === 0) continue;
    const files = sanitizeTurnChangedFiles(rawFiles);
    if (files && files.length > 0) {
      result.set(messageId, files);
    }
  }
  return result;
}

/**
 * Drop entries anchored to message ids that are no longer on the active branch
 * (e.g. after a live Message Edit `MESSAGES_SNAPSHOT`). Returns `prev` unchanged
 * when nothing was pruned so subscribers keep reference stability.
 */
export function pruneTurnFilesMap(
  prev: TurnFilesMap,
  survivingIds: ReadonlySet<string>,
): TurnFilesMap {
  if (prev.size === 0) return prev;
  let pruned = false;
  const next = new Map<string, TurnChangedFile[]>();
  for (const [messageId, files] of prev) {
    if (survivingIds.has(messageId)) {
      next.set(messageId, files);
    } else {
      pruned = true;
    }
  }
  return pruned ? next : prev;
}
