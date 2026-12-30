"use client";

import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type {
  FilePendingComment,
  PendingComment,
  ResponsePendingComment,
} from "@/lib/features/code/pending-comments/types";
import {
  createPendingCommentsStore,
  type PendingCommentsSnapshot,
  type PendingCommentsStore,
} from "@/lib/features/code/pending-comments-store";

interface PendingCommentsContextValue {
  store: PendingCommentsStore;
  sessionId: string;
}

const PendingCommentsContext =
  createContext<PendingCommentsContextValue | null>(null);

export interface PendingCommentsProviderProps {
  sessionId: string;
  children: React.ReactNode;
}

export const PendingCommentsProvider: React.FC<PendingCommentsProviderProps> = ({
  sessionId,
  children,
}) => {
  const storeRef = useRef<{
    sessionId: string;
    store: PendingCommentsStore;
  } | null>(null);
  if (storeRef.current === null || storeRef.current.sessionId !== sessionId) {
    storeRef.current = {
      sessionId,
      store: createPendingCommentsStore(sessionId),
    };
  }
  const store = storeRef.current.store;
  const value = useMemo(() => ({ store, sessionId }), [store, sessionId]);

  return (
    <PendingCommentsContext.Provider value={value}>
      {children}
    </PendingCommentsContext.Provider>
  );
};

export interface PendingCommentsApi {
  readonly snapshot: PendingCommentsSnapshot;
  readonly comments: readonly PendingComment[];
  readonly byMessageId: ReadonlyMap<string, readonly ResponsePendingComment[]>;
  readonly byFile: ReadonlyMap<string, readonly FilePendingComment[]>;
  readonly byFileAndStartLine: ReadonlyMap<
    string,
    ReadonlyMap<number, FilePendingComment>
  >;
  readonly countByFile: ReadonlyMap<string, number>;
  readonly upsert: (comment: PendingComment) => void;
  readonly merge: (comments: readonly PendingComment[]) => void;
  readonly remove: (id: string) => void;
  readonly clear: () => void;
}

export function usePendingComments(): PendingCommentsApi {
  const context = useContext(PendingCommentsContext);
  if (!context) {
    throw new Error(
      "usePendingComments must be used within PendingCommentsProvider",
    );
  }
  const { store } = context;
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );

  return useMemo(
    () => ({
      snapshot,
      comments: snapshot.comments,
      byMessageId: snapshot.byMessageId,
      byFile: snapshot.byFile,
      byFileAndStartLine: snapshot.byFileAndStartLine,
      countByFile: snapshot.countByFile,
      upsert: store.upsert,
      merge: store.merge,
      remove: store.remove,
      clear: store.clear,
    }),
    [snapshot, store],
  );
}
