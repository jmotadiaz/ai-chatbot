"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { InputContent, Message } from "@ag-ui/client";
import type { PendingQueues } from "@/lib/features/code/pending-queues";
import type { TurnFilesMap } from "@/lib/features/code/turn-files";
import {
  projectTranscript,
  type TranscriptProjection,
} from "@/lib/features/code/transcript-projector";
import {
  createCodingAgentSessionStore,
  type AgentStatus,
  type CodingAgentSessionStore,
  type CodingAgentSessionStoreArgs,
  type InteractiveCodingAgentSessionStoreArgs,
  type ReadonlyCodingAgentSessionStoreArgs,
  type SendMessageOptions,
  type SendMessageResult,
} from "@/lib/features/code/coding-agent-session-store";

export {
  statusFromEvent,
} from "@/lib/features/code/coding-agent-session-store/agent-event-reducer";
export {
  isDuplicateToolCallStart,
} from "@/lib/features/code/coding-agent-session-store/coding-agent-session-store";
export type {
  AgentStatus,
  SendMessageOptions,
  SendMessageResult,
  InteractiveCodingAgentSessionStoreArgs,
  ReadonlyCodingAgentSessionStoreArgs,
} from "@/lib/features/code/coding-agent-session-store";
export type { SessionCursor, SessionSnapshot } from "@/lib/features/code/types";

export type UseCodingAgentArgs = CodingAgentSessionStoreArgs;

export interface UseCodingAgentResult {
  messages: Message[];
  projection: TranscriptProjection;
  /**
   * Ephemeral React key overrides for user messages whose optimistic id was
   * reconciled to the worker's persisted UUID via `MESSAGES_SNAPSHOT`.
   * Keyed by persisted `message.id` -> initial `optimistic-...` key so
   * `AgentConversation` keeps the bubble mounted without re-running its
   * entrance animation.
   */
  renderKeyByMessageId: ReadonlyMap<string, string>;
  toolErrors: ReadonlyMap<string, true>;
  /** Per-turn changed files, keyed by the turn's last assistant message id. */
  turnFiles: TurnFilesMap;
  /** Persisted Comment Threads merged with live replies from the active Turn. */
  commentThreads: TranscriptProjection["commentThreads"];
  isRunning: boolean;
  isLoading: boolean;
  /**
   * Send `content`. Resolves `{ accepted: true }` when the worker accepted it
   * (a fresh turn opened idle, or plain text queued mid-turn) and
   * `{ accepted: false }` when it was rejected with the reason already in the
   * banner. A rejection before RUN_STARTED also reports
   * `rejectedBeforeStart: true` so the caller can re-merge rejected comments.
   */
  sendMessage: (
    content: string | InputContent[],
    options?: SendMessageOptions,
  ) => Promise<SendMessageResult>;
  /**
   * Resolve or reopen a Comment Thread through the Bridge route and patch the
   * store snapshot on success. Resolves false on any rejection/error.
   */
  setCommentThreadResolved: (
    threadId: string,
    resolved: boolean,
  ) => Promise<boolean>;
  /**
   * The worker's two pending queues, stored raw: the queue-update event and
   * `snapshot.pending` feed this one value, and each surface derives what it
   * shows from it (no second source, no reconciliation).
   */
  pendingQueues: PendingQueues;
  /** Enqueue `text` for end-of-turn delivery; rejects (text preserved by caller) on failure. */
  enqueueFollowUp: (text: string) => Promise<void>;
  /** Discard the pending queue without executing; rejects on failure. */
  clearQueue: () => Promise<void>;
  /** Promote `text` to steering (clear-then-enqueue, exactly once); rejects on failure. */
  promoteToSteering: (text: string) => Promise<void>;
  status: AgentStatus;
  error: string | null;
  /**
   * Abort the active turn. Drains the worker queue as part of the abort
   * and resolves with the drained text (if any) so the caller can restore
   * it to the textarea as an editable draft — never auto-reenqueued, never
   * executed. Resolves null when nothing was pending or the abort failed
   * (the error then surfaces in the banner).
   */
  cancel: () => Promise<string | null>;
}

/**
 * The read-only session's result: it observes the stream and snapshot but
 * exposes none of the mutating commands, so calling one is a compile error.
 */
export type ReadonlyCodingAgentResult = Omit<
  UseCodingAgentResult,
  | "sendMessage"
  | "setCommentThreadResolved"
  | "enqueueFollowUp"
  | "clearQueue"
  | "promoteToSteering"
  | "cancel"
>;

export function useCodingAgent(
  args: ReadonlyCodingAgentSessionStoreArgs,
): ReadonlyCodingAgentResult;
export function useCodingAgent(
  args: InteractiveCodingAgentSessionStoreArgs,
): UseCodingAgentResult;
export function useCodingAgent(
  args: CodingAgentSessionStoreArgs,
): UseCodingAgentResult | ReadonlyCodingAgentResult;
export function useCodingAgent(
  args: UseCodingAgentArgs,
): UseCodingAgentResult | ReadonlyCodingAgentResult {
  const { project, sessionId, parentSessionId } = args;
  const isReadonly = args.mode === "readonly";
  const modelId = isReadonly ? undefined : args.modelId;
  const thinkingLevel = isReadonly ? undefined : args.thinkingLevel;
  const storeRef = useRef<{
    key: string;
    store: CodingAgentSessionStore;
  } | null>(null);
  const key = `${project}\u0000${sessionId}\u0000${parentSessionId ?? ""}\u0000${isReadonly ? "readonly" : "interactive"}`;
  if (storeRef.current === null || storeRef.current.key !== key) {
    storeRef.current = {
      key,
      store: createCodingAgentSessionStore(args),
    };
  }
  const store = storeRef.current.store;

  useEffect(() => {
    if (isReadonly || modelId === undefined) return;
    store.setTurnConfig({ modelId, thinkingLevel });
  }, [store, isReadonly, modelId, thinkingLevel]);

  useEffect(() => {
    const stop = store.start();
    return stop;
  }, [store]);

  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );

  const projection = useMemo(
    () =>
      projectTranscript({
        messages: state.messages,
        toolErrors: state.toolErrors,
        toolTimings: state.toolTimings,
        turnFiles: state.turnFiles,
        commentThreads: state.commentThreads,
        activeTurnThreadIds: state.activeTurnThreadIds,
        commentTurnUserMessageIdByThreadId:
          state.commentTurnUserMessageIdByThreadId,
        isRunning: state.isRunning,
        project,
        enableResponseComments: !isReadonly,
      }),
    [
      state.messages,
      state.toolErrors,
      state.toolTimings,
      state.turnFiles,
      state.commentThreads,
      state.activeTurnThreadIds,
      state.commentTurnUserMessageIdByThreadId,
      state.isRunning,
      project,
      isReadonly,
    ],
  );

  const observed = {
    messages: state.messages,
    projection,
    renderKeyByMessageId: state.renderKeyByMessageId,
    toolErrors: state.toolErrors,
    turnFiles: state.turnFiles,
    commentThreads: projection.commentThreads,
    isRunning: state.isRunning,
    isLoading: state.isLoading,
    pendingQueues: state.pendingQueues,
    status: state.status,
    error: state.error,
  };

  if (isReadonly) return observed;

  return {
    ...observed,
    sendMessage: store.sendMessage,
    setCommentThreadResolved: store.setCommentThreadResolved,
    enqueueFollowUp: store.enqueueFollowUp,
    clearQueue: store.clearQueue,
    promoteToSteering: store.promoteToSteering,
    cancel: store.cancel,
  };
}
