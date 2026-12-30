import {
  isResponseComment,
  pendingCommentsStorageKey,
  type FilePendingComment,
  type PendingComment,
  type ResponsePendingComment,
} from "../pending-comments/types";
import type {
  PendingCommentsSnapshot,
  PendingCommentsStorage,
  PendingCommentsStore,
  PendingCommentsStoreDeps,
} from "./types";

function defaultStorage(): PendingCommentsStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function loadComments(
  storage: PendingCommentsStorage | null,
  key: string,
): PendingComment[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PendingComment =>
        typeof entry === "object" && entry !== null,
    );
  } catch {
    return [];
  }
}

function persistComments(
  storage: PendingCommentsStorage | null,
  key: string,
  comments: readonly PendingComment[],
): void {
  if (!storage) return;
  try {
    if (comments.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(comments));
    }
  } catch {
    // Storage full or unavailable: comments just won't survive a refresh.
  }
}

function isReply(comment: PendingComment): boolean {
  return typeof comment.threadId === "string" && comment.threadId.length > 0;
}

/**
 * Two pending comments claim the same slot: replies collide on `threadId`,
 * new comments collide when their anchor ranges overlap (which includes the
 * exact same anchor).
 */
function sameSlot(a: PendingComment, b: PendingComment): boolean {
  const aReply = isReply(a);
  const bReply = isReply(b);
  if (aReply || bReply) {
    return aReply && bReply && a.threadId === b.threadId;
  }
  if (isResponseComment(a) || isResponseComment(b)) {
    return (
      isResponseComment(a) &&
      isResponseComment(b) &&
      a.messageId === b.messageId &&
      a.startLine <= b.endLine &&
      b.startLine <= a.endLine
    );
  }
  return (
    a.file === b.file &&
    a.startLine <= b.endLine &&
    b.startLine <= a.endLine
  );
}

function matchesForMerge(
  candidate: PendingComment,
  incoming: PendingComment,
): boolean {
  if (candidate.id === incoming.id) return true;
  return sameSlot(candidate, incoming);
}

function sameArray<T>(
  previous: readonly T[] | undefined,
  next: readonly T[],
): boolean {
  if (!previous || previous.length !== next.length) return false;
  for (let i = 0; i < next.length; i += 1) {
    if (previous[i] !== next[i]) return false;
  }
  return true;
}

function reuseArray<T>(
  previous: readonly T[] | undefined,
  next: readonly T[],
): readonly T[] {
  return sameArray(previous, next) ? previous! : next;
}

function reuseMap<K, V>(
  previous: ReadonlyMap<K, V> | undefined,
  next: Map<K, V>,
): ReadonlyMap<K, V> {
  if (previous && previous.size === next.size) {
    let same = true;
    for (const [key, value] of next) {
      if (!previous.has(key) || previous.get(key) !== value) {
        same = false;
        break;
      }
    }
    if (same) return previous;
  }
  return next;
}

/**
 * Rebuilds every precomputed index once per mutation, reusing the previous
 * reference for any index (and any per-key array/map) whose contents did not
 * change. Consumers such as memoized messages can then depend on the map or
 * on a single message's comment list without re-rendering on unrelated edits.
 */
function buildSnapshot(
  comments: readonly PendingComment[],
  previous?: PendingCommentsSnapshot,
): PendingCommentsSnapshot {
  const messageEntries = new Map<string, ResponsePendingComment[]>();
  const fileEntries = new Map<string, FilePendingComment[]>();
  const lineEntries = new Map<
    string,
    ReadonlyMap<number, FilePendingComment>
  >();

  for (const comment of comments) {
    if (isResponseComment(comment)) {
      const list = messageEntries.get(comment.messageId) ?? [];
      list.push(comment);
      messageEntries.set(comment.messageId, list);
      continue;
    }
    const list = fileEntries.get(comment.file) ?? [];
    list.push(comment);
    fileEntries.set(comment.file, list);
  }

  const byMessageIdMap = new Map<string, readonly ResponsePendingComment[]>();
  for (const [messageId, list] of messageEntries) {
    byMessageIdMap.set(
      messageId,
      reuseArray(previous?.byMessageId.get(messageId), list),
    );
  }

  const byFileMap = new Map<string, readonly FilePendingComment[]>();
  for (const [file, list] of fileEntries) {
    byFileMap.set(file, reuseArray(previous?.byFile.get(file), list));
    const byStartLine = new Map<number, FilePendingComment>();
    for (const comment of list) {
      byStartLine.set(comment.startLine, comment);
    }
    lineEntries.set(
      file,
      reuseMap(previous?.byFileAndStartLine.get(file), byStartLine),
    );
  }

  // Replies target an already-open thread; only new file comments count as
  // pending for the File Browser counter.
  const countByFileMap = new Map<string, number>();
  for (const [file, list] of fileEntries) {
    const count = list.filter((comment) => !isReply(comment)).length;
    if (count > 0) countByFileMap.set(file, count);
  }

  const byFileAndStartLineMap = new Map<
    string,
    ReadonlyMap<number, FilePendingComment>
  >();
  for (const [file, map] of lineEntries) {
    byFileAndStartLineMap.set(file, map);
  }

  return Object.freeze({
    comments: Object.freeze([...comments]),
    byMessageId: reuseMap(previous?.byMessageId, byMessageIdMap),
    byFile: reuseMap(previous?.byFile, byFileMap),
    byFileAndStartLine: reuseMap(
      previous?.byFileAndStartLine,
      byFileAndStartLineMap,
    ),
    countByFile: reuseMap(previous?.countByFile, countByFileMap),
  });
}

/**
 * Shared server/hydration snapshot: constant identity so React's
 * `useSyncExternalStore` can use it during SSR and hydration for every store.
 */
const EMPTY_SERVER_SNAPSHOT: PendingCommentsSnapshot = buildSnapshot(
  Object.freeze([] as PendingComment[]),
);

export function getEmptyPendingCommentsSnapshot(): PendingCommentsSnapshot {
  return EMPTY_SERVER_SNAPSHOT;
}

export function createPendingCommentsStore(
  sessionId: string,
  deps: PendingCommentsStoreDeps = {},
): PendingCommentsStore {
  const storage =
    "storage" in deps ? (deps.storage ?? null) : defaultStorage();
  const key = deps.storageKey ?? pendingCommentsStorageKey(sessionId);
  const listeners = new Set<() => void>();

  // Read synchronously so the first client snapshot is already populated:
  // there is no empty hydration window and navigating routes never drops
  // drafts back to an empty list.
  let snapshot = buildSnapshot(loadComments(storage, key));

  const commit = (comments: PendingComment[]) => {
    persistComments(storage, key, comments);
    snapshot = buildSnapshot(comments, snapshot);
    listeners.forEach((listener) => listener());
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => EMPTY_SERVER_SNAPSHOT,
    upsert(comment) {
      const matches = (candidate: PendingComment) =>
        candidate.id === comment.id || sameSlot(candidate, comment);
      const firstMatch = snapshot.comments.findIndex(matches);
      const next =
        firstMatch === -1
          ? [...snapshot.comments, comment]
          : snapshot.comments.flatMap((candidate, index) => {
              if (index === firstMatch) return [comment];
              return matches(candidate) ? [] : [candidate];
            });
      // An identical upsert must not churn snapshot references or re-persist.
      if (sameArray(snapshot.comments, next)) return;
      commit(next);
    },
    merge(comments) {
      if (comments.length === 0) return;
      const next = [...snapshot.comments];
      let changed = false;
      for (const incoming of comments) {
        if (
          next.some((candidate) => matchesForMerge(candidate, incoming))
        ) {
          // The local draft wins: an edited or newer pending comment is never
          // overwritten by a restored copy of an older rejected send.
          continue;
        }
        next.push(incoming);
        changed = true;
      }
      if (!changed) return;
      commit(next);
    },
    remove(id) {
      if (!snapshot.comments.some((comment) => comment.id === id)) return;
      commit(snapshot.comments.filter((comment) => comment.id !== id));
    },
    clear() {
      commit([]);
    },
  };
}
