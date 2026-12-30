import type { SessionCursor, SessionSnapshot } from "../types";
import { writeClientTrace } from "../client-trace";
import {
  pendingQueuesOf,
} from "../pending-queues";
import { turnFilesMapFromRecord } from "../turn-files";
import {
  deriveCommentTurnUserMessageIdByThreadId,
  toolErrorsFromMessages,
} from "./agent-event-reducer";
import type {
  CodingAgentTransport,
  ControlState,
  PageDocumentTarget,
  PageWindowTarget,
  PublicSnapshot,
} from "./types";

type TraceInput = Parameters<typeof writeClientTrace>[0];

const MAX_CONNECT_ATTEMPTS = 4; // 1 initial + 3 retries
const CONNECT_BACKOFF_MS = [300, 600, 1200]; // delay before retry attempts 1, 2, 3

export function isCursorResetError(err: unknown): boolean {
  return (
    (typeof err === "object" &&
      err !== null &&
      "status" in err &&
      (err as { status?: unknown }).status === 409) ||
    (err instanceof Error && err.message.includes("Cursor reset required"))
  );
}

export function isAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const name = err.name.toLowerCase();
  const msg = err.message.toLowerCase();
  return name === "aborterror" || /aborted|fetch is aborted/.test(msg);
}

export interface SessionLifecycleDeps {
  agent: CodingAgentTransport;
  project: string;
  sessionId: string;
  parentSessionId?: string;
  initialSnapshot?: SessionSnapshot | null;
  fetch: typeof fetch;
  documentTarget: PageDocumentTarget | null;
  windowTarget: PageWindowTarget | null;
  getControl(): ControlState;
  updateControl(patch: Partial<ControlState>): void;
  applySnapshotPatch(
    patch: Partial<PublicSnapshot>,
    options?: { defer?: boolean },
  ): void;
  /** Opens the AG-UI subscription wiring; returns its unsubscribe. */
  subscribeAgent(): () => void;
}

export interface SessionLifecycle {
  start(): () => void;
}

/**
 * Owns the reconnect/stream lifecycle: connect with backoff and 409 snapshot
 * recovery, ensureConnected/cutStream, the seven page listeners, and the
 * agent subscription itself. It never opens anything until `start()` runs on
 * the client (`useEffect`), so SSR creates the store without touching the
 * transport or browser targets.
 */
export function createSessionLifecycle(
  deps: SessionLifecycleDeps,
): SessionLifecycle {
  const {
    agent,
    project,
    sessionId,
    parentSessionId,
    initialSnapshot,
    fetch: fetchImpl,
    documentTarget,
    windowTarget,
    getControl,
    updateControl,
    applySnapshotPatch,
    subscribeAgent,
  } = deps;

  const trace = (input: TraceInput) => writeClientTrace(input, fetchImpl);

  let activeStop: (() => void) | null = null;

  const start = (): (() => void) => {
    if (activeStop) return activeStop;

    let cancelled = false;
    let retriedAfterCursorReset = false;
    let connecting = false;
    // Marks the in-flight connect() call as interrupted before
    // detachActiveRun() or abortRun(), because detachActiveRun() completes
    // the RxJS stream without throwing AbortError.
    let activeConnectInterrupted: (() => void) | null = null;
    let recovering = false;
    let pendingRetryTimer: ReturnType<typeof setTimeout> | null = null;

    const cancelPendingRetry = () => {
      if (pendingRetryTimer) {
        clearTimeout(pendingRetryTimer);
        pendingRetryTimer = null;
      }
    };

    const connect = async (cursor: SessionCursor, attempt = 0) => {
      if (cancelled || connecting) return;
      connecting = true;
      let interrupted = false;
      const markInterrupted = () => {
        interrupted = true;
      };
      activeConnectInterrupted = markInterrupted;
      let reloadAfterCursorReset = false;
      const runId = crypto.randomUUID();
      trace({
        runId,
        sessionId,
        eventName: "client.connect.start",
        payload: { project, cursor, attempt },
      });
      try {
        await agent.connectAgent({
          runId,
          context: [
            { description: "project", value: project },
            { description: "sessionId", value: sessionId },
            ...(parentSessionId
              ? [{ description: "parentSessionId", value: parentSessionId }]
              : []),
          ],
          forwardedProps: { afterSeq: cursor.seq, epoch: cursor.epoch },
        });
        if (cancelled || interrupted) {
          trace({
            runId,
            sessionId,
            eventName: "client.connect.aborted",
            payload: {
              attempt,
              reason: cancelled ? "unmounted" : "interrupted",
            },
          });
        } else {
          trace({ runId, sessionId, eventName: "client.connect.complete" });
        }
      } catch (err) {
        if (cancelled) return;
        if (isCursorResetError(err) && !retriedAfterCursorReset) {
          retriedAfterCursorReset = true;
          reloadAfterCursorReset = true;
        } else if (isAbortError(err)) {
          // Deliberate cut (e.g. tab hidden). Swallow silently.
          trace({
            runId,
            sessionId,
            eventName: "client.connect.aborted",
            payload: { attempt },
          });
        } else if (attempt + 1 < MAX_CONNECT_ATTEMPTS) {
          const delay = CONNECT_BACKOFF_MS[attempt]!;
          trace({
            runId,
            sessionId,
            eventName: "client.connect.retry",
            payload: { attempt, delayMs: delay, next: attempt + 1 },
          });
          cancelPendingRetry();
          pendingRetryTimer = setTimeout(() => {
            pendingRetryTimer = null;
            void connect(cursor, attempt + 1);
          }, delay);
        } else {
          trace({
            runId,
            sessionId,
            eventName: "client.connect.failed",
            level: "error",
            payload: {
              message: err instanceof Error ? err.message : String(err),
              attempts: MAX_CONNECT_ATTEMPTS,
            },
          });
          if (!cancelled) {
            applySnapshotPatch({
              isRunning: false,
              status: { kind: "idle" },
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } finally {
        if (activeConnectInterrupted === markInterrupted) {
          activeConnectInterrupted = null;
        }
        connecting = false;
      }
      if (reloadAfterCursorReset && !cancelled) {
        await loadSnapshot();
      }
    };

    const loadSnapshot = async () => {
      updateControl({ pendingOptimisticId: null });
      try {
        const query = new URLSearchParams();
        if (parentSessionId) query.set("parentSessionId", parentSessionId);
        if (parentSessionId) query.set("project", project);
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        const response = await fetchImpl(
          `/api/agent/code/sessions/${encodeURIComponent(sessionId)}/snapshot${suffix}`,
        );
        if (!response.ok) {
          throw new Error(
            `Failed to load coding-agent session: ${response.status}`,
          );
        }
        const snapshot = (await response.json()) as SessionSnapshot;
        if (cancelled) return;

        updateControl({ pendingOptimisticId: null });
        agent.setMessages(snapshot.messages);
        updateControl({
          cursor: snapshot.cursor,
          pendingTerminalCursor: null,
          shouldReconnect: snapshot.running,
        });
        const commentThreads = snapshot.commentThreads
          ? [...snapshot.commentThreads]
          : [];
        applySnapshotPatch({
          messages: [...agent.messages],
          isLoading: false,
          isRunning: snapshot.running,
          status: snapshot.running ? { kind: "thinking" } : { kind: "idle" },
          error: null,
          toolErrors: toolErrorsFromMessages(snapshot.messages),
          toolTimings: new Map(),
          turnFiles: turnFilesMapFromRecord(snapshot.turnFiles),
          // Rehydration (ticket 04): seed the queues from the worker's
          // surviving queues (follow-up or promoted steering); the connect
          // stream's queue-updates sync them from here on.
          pendingQueues: pendingQueuesOf(snapshot.pending),
          commentThreads,
          activeTurnThreadIds: snapshot.activeTurnThreadIds
            ? [...snapshot.activeTurnThreadIds]
            : [],
          commentTurnUserMessageIdByThreadId:
            deriveCommentTurnUserMessageIdByThreadId(commentThreads),
        });
        if (snapshot.running && snapshot.cursor) {
          // Do not await the full SSE stream here: callers (including the
          // null-cursor branch of ensureConnected) need loadSnapshot() to
          // settle once state is hydrated so `recovering` is released.
          void connect(snapshot.cursor);
        }
      } catch (err) {
        if (cancelled) return;
        applySnapshotPatch({
          isLoading: false,
          isRunning: false,
          status: { kind: "idle" },
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

    // Kills any zombie stream (e.g. a page frozen mid-request by the mobile OS)
    // before resuming, then resumes from the last acknowledged cursor.
    const ensureConnected = async (reason: string) => {
      if (cancelled || recovering) return;
      if (!getControl().shouldReconnect) return;
      cancelPendingRetry();
      const cursor = getControl().cursor;
      if (!cursor) {
        // Run started but no cursor event has arrived yet (e.g. tab was
        // hidden before RUN_STARTED). Fall back to snapshot, which fetches
        // a fresh cursor and will reconnect itself if still running.
        trace({
          runId: crypto.randomUUID(),
          sessionId,
          eventName: "client.reconnect.trigger",
          payload: {
            reason,
            fallback: "loadSnapshot",
            reason_detail: "null_cursor",
          },
        });
        recovering = true;
        try {
          await loadSnapshot();
        } finally {
          recovering = false;
        }
        return;
      }
      let shouldConnect = false;
      recovering = true;
      try {
        trace({
          runId: crypto.randomUUID(),
          sessionId,
          eventName: "client.reconnect.trigger",
          payload: { reason },
        });
        activeConnectInterrupted?.();
        await agent.detachActiveRun();
        if (cancelled) return;
        updateControl({ pendingOptimisticId: null });
        shouldConnect = true;
      } finally {
        // Release `recovering` before starting the new stream so a later
        // pageshow/online/focus can still break out if this reconnect hangs.
        recovering = false;
      }
      if (shouldConnect && !cancelled) {
        void connect(cursor);
      }
    };

    const cutStream = (reason: string) => {
      if (!getControl().shouldReconnect) return;
      cancelPendingRetry();
      updateControl({ pendingOptimisticId: null });
      trace({
        runId: crypto.randomUUID(),
        sessionId,
        eventName: "client.stream.cut",
        payload: { reason },
      });
      activeConnectInterrupted?.();
      agent.abortRun();
    };

    const reconnectNow = (reason: string) => {
      if (cancelled || recovering) return;
      if (!getControl().shouldReconnect) return;
      void ensureConnected(reason);
    };

    const handleVisibilityChange = () => {
      if (documentTarget?.visibilityState === "hidden") {
        cutStream("visibility:hidden");
        return;
      }
      reconnectNow("visibility:visible");
    };
    // Page Lifecycle API (Chrome/Edge Mobile/Desktop): fired before the OS
    // freezes the page execution context mid-request.
    const handleFreeze = () => {
      cutStream("freeze");
    };
    // Fired when the page is un-frozen (resumed) by the OS.
    const handleResume = () => {
      reconnectNow("resume");
    };
    // Standard bfcache entry event (and page dismissal).
    const handlePageHide = () => {
      cutStream("pagehide");
    };
    // iOS Safari can restore a frozen page from bfcache without re-running
    // effects or firing visibilitychange — pageshow is the reliable signal.
    const handlePageShow = () => {
      reconnectNow("pageshow");
    };
    const handleOnline = () => {
      if (documentTarget?.visibilityState !== "visible") return;
      reconnectNow("online");
    };
    const handleFocus = () => {
      if (documentTarget?.visibilityState !== "visible") return;
      reconnectNow("focus");
    };

    const unsubscribeAgent = subscribeAgent();

    if (documentTarget) {
      documentTarget.addEventListener("visibilitychange", handleVisibilityChange);
      documentTarget.addEventListener("freeze", handleFreeze);
      documentTarget.addEventListener("resume", handleResume);
    }
    if (windowTarget) {
      windowTarget.addEventListener("pagehide", handlePageHide);
      windowTarget.addEventListener("pageshow", handlePageShow);
      windowTarget.addEventListener("online", handleOnline);
      windowTarget.addEventListener("focus", handleFocus);
    }

    const stop = () => {
      if (cancelled) return;
      cancelled = true;
      if (activeStop === stop) activeStop = null;
      cancelPendingRetry();
      if (documentTarget) {
        documentTarget.removeEventListener("visibilitychange", handleVisibilityChange);
        documentTarget.removeEventListener("freeze", handleFreeze);
        documentTarget.removeEventListener("resume", handleResume);
      }
      if (windowTarget) {
        windowTarget.removeEventListener("pagehide", handlePageHide);
        windowTarget.removeEventListener("pageshow", handlePageShow);
        windowTarget.removeEventListener("online", handleOnline);
        windowTarget.removeEventListener("focus", handleFocus);
      }
      unsubscribeAgent();
      void agent.abortRun();
    };
    activeStop = stop;

    if (initialSnapshot) {
      // The server render already delivered the messages and the cursor they
      // correspond to. On the first start those seed ControlState; on a
      // reentrant start (React StrictMode start → stop → start) ControlState
      // may have moved on, so decide from the live values instead of the
      // stale seed. The worker replays everything after the cursor,
      // including whatever it emitted while the HTML was in flight;
      // loadSnapshot stays reachable as the recovery path (409 cursor reset
      // from a worker restart, or a run with no cursor yet).
      const current = getControl();
      if (current.shouldReconnect && current.cursor) {
        void connect(current.cursor);
      }
    } else {
      void loadSnapshot();
    }

    return stop;
  };

  return { start };
}
