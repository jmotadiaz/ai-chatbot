import type {
  FilePendingComment,
  PendingComment,
  ResponsePendingComment,
} from "../pending-comments/types";

export interface PendingCommentsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PendingCommentsStoreDeps {
  storage?: PendingCommentsStorage | null;
  /** Overrides the storage key; defaults to `coding-agent:comments:<sessionId>`. */
  storageKey?: string;
  /** Alias for `storageKey`. */
  key?: string;
}

export interface PendingCommentsSnapshot {
  readonly comments: readonly PendingComment[];
  readonly byMessageId: ReadonlyMap<string, readonly ResponsePendingComment[]>;
  readonly byFile: ReadonlyMap<string, readonly FilePendingComment[]>;
  readonly byFileAndStartLine: ReadonlyMap<
    string,
    ReadonlyMap<number, FilePendingComment>
  >;
  readonly countByFile: ReadonlyMap<string, number>;
}

export interface PendingCommentsStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PendingCommentsSnapshot;
  getServerSnapshot: () => PendingCommentsSnapshot;
  upsert: (comment: PendingComment) => void;
  remove: (id: string) => void;
  clear: () => void;
}
