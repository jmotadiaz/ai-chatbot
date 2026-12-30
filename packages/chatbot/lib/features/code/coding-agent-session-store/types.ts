import type {
  AgentSubscriber,
  InputContent,
  Message,
  RunAgentParameters,
} from "@ag-ui/client";
import type { CommentThread, OutgoingComment } from "coding-agent/protocol";
import type { ConnectableHttpAgentConfig } from "../connectable-http-agent";
import type { PendingQueues } from "../pending-queues";
import type { TurnFilesMap } from "../turn-files";
import type { SessionCursor, SessionSnapshot } from "../types";
import type { ThinkingLevel } from "@/lib/features/foundation-model/config";

export type AgentStatus =
  | { kind: "idle" }
  | { kind: "thinking" }
  | { kind: "writing" }
  | { kind: "tool_calling"; toolName: string; toolCallId?: string }
  | { kind: "step_running"; stepName: string };

export interface ToolTiming {
  startedAt: number;
  finishedAt?: number;
}

/**
 * The framework-free snapshot exposed to React (and to tests). It is always
 * replaced, never mutated, and `messages` is a defensive copy so React can
 * hold the server snapshot across renders while the transport mutates its own
 * message array.
 */
export interface PublicSnapshot {
  messages: Message[];
  isRunning: boolean;
  isLoading: boolean;
  status: AgentStatus;
  error: string | null;
  renderKeyByMessageId: ReadonlyMap<string, string>;
  toolErrors: ReadonlyMap<string, true>;
  toolTimings: ReadonlyMap<string, ToolTiming>;
  turnFiles: TurnFilesMap;
  pendingQueues: PendingQueues;
  commentThreads: readonly CommentThread[];
  activeTurnThreadIds: readonly string[];
  /**
   * Initial user message id of the Turn that owns each thread's latest user
   * comment. Survives RUN_FINISHED so an old Turn's tool call is never
   * re-projected into a newer Turn.
   */
  commentTurnUserMessageIdByThreadId: Readonly<Record<string, string>>;
}

/**
 * Mutable session state that never belongs in a React snapshot: the reconnect
 * cursor, the retained terminal cursor, the reconnect flag, and the optimistic
 * message id waiting to be bound by the next `MESSAGES_SNAPSHOT`.
 */
export interface ControlState {
  cursor: SessionCursor | null;
  pendingTerminalCursor: SessionCursor | null;
  shouldReconnect: boolean;
  pendingOptimisticId: string | null;
}

/**
 * Live per-turn configuration. Seeded from the store args so the first render
 * and synchronous tests never see an empty model/thinking window; updated via
 * `setTurnConfig` when the React adapter receives new props.
 */
export interface TurnConfig {
  modelId: string;
  thinkingLevel?: ThinkingLevel | null;
}

export interface SendMessageOptions {
  /**
   * Message Edit (ADR 0015): id of the user Message being rewritten. The
   * client drops it and everything after it before sending, and the worker
   * rewinds the Pi session to just before that Message before prompting.
   */
  branchFromMessageId?: string;
  /** Structured comments submitted alongside the prompt (spec D2). */
  comments?: OutgoingComment[];
}

/**
 * Outcome of `sendMessage`. `rejectedBeforeStart` tells the caller that the
 * Turn never started (the optimistic message was rolled back) so it can
 * re-merge rejected comments into `PendingCommentsStore`; failures after
 * `RUN_STARTED` keep the optimistic message and never restore comments.
 */
export interface SendMessageResult {
  accepted: boolean;
  rejectedBeforeStart?: boolean;
}

interface CodingAgentSessionStoreCommonArgs {
  project: string;
  sessionId: string;
  /** Set for subagent sub-sessions: the parent app session id (access guard). */
  parentSessionId?: string;
  /**
   * Snapshot fetched during the server render. It is the exact payload the
   * `/snapshot` route serves, produced by the same worker RPC, so seeding from
   * it introduces no second source of truth: the worker still decides both the
   * messages and the cursor they correspond to, and AG-UI events still reach
   * the store through the single `agent.subscribe` path.
   *
   * When present the store skips its own initial fetch and resumes straight
   * from the seeded cursor. Everything the worker emitted between the server
   * render and that connect is replayed by the existing `afterSeq` protocol,
   * so the seed being a few hundred milliseconds old is not a correctness
   * problem. Null (worker unreachable at render time) falls back to the
   * client-side fetch, which surfaces the failure the way it always has.
   */
  initialSnapshot?: SessionSnapshot | null;
}

/**
 * The interactive session (the default): a model and optional reasoning level
 * travel with every prompt, and the five commands are live.
 */
export interface InteractiveCodingAgentSessionStoreArgs
  extends CodingAgentSessionStoreCommonArgs {
  mode?: "interactive";
  modelId: string;
  /**
   * Reasoning level to apply to this turn. Like the model, it is lazy: it
   * travels with the prompt and the worker applies it before the run. Null
   * (level not resolved yet) leaves the choice to the server's catalog default.
   */
  thinkingLevel?: ThinkingLevel | null;
}

/**
 * The read-only session (subagent view): connect, snapshot and subscription
 * work as in the interactive mode, but there is no model to send with and
 * every command is inert.
 */
export interface ReadonlyCodingAgentSessionStoreArgs
  extends CodingAgentSessionStoreCommonArgs {
  mode: "readonly";
}

export type CodingAgentSessionStoreArgs =
  | InteractiveCodingAgentSessionStoreArgs
  | ReadonlyCodingAgentSessionStoreArgs;

export interface CodingAgentSessionStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PublicSnapshot;
  getServerSnapshot(): PublicSnapshot;
  /**
   * Starts the session lifecycle (agent subscription, page listeners, snapshot
   * load or cursor connect). Idempotent while active and reentrant after a
   * stop (React StrictMode): each call returns an idempotent `stop`.
   */
  start(): () => void;
  setTurnConfig(config: Partial<TurnConfig>): void;
  /**
   * Send `content`. Resolves `{ accepted: true }` when the worker accepted it
   * (a fresh turn opened idle, or plain text queued mid-turn) and
   * `{ accepted: false }` when it was rejected with the reason already in the
   * banner. A rejection before `RUN_STARTED` also reports
   * `rejectedBeforeStart: true` after rolling back the optimistic message.
   */
  sendMessage(
    content: string | InputContent[],
    options?: SendMessageOptions,
  ): Promise<SendMessageResult>;
  /** Resolve or reopen a Comment Thread and patch the snapshot on success. */
  setCommentThreadResolved(
    threadId: string,
    resolved: boolean,
  ): Promise<boolean>;
  enqueueFollowUp(text: string): Promise<void>;
  clearQueue(): Promise<void>;
  promoteToSteering(text: string): Promise<void>;
  cancel(): Promise<string | null>;
}

/**
 * The narrow transport surface the store drives. `ConnectableHttpAgent`
 * satisfies it structurally; tests inject a fake with the same methods and no
 * browser, React or jsdom requirement.
 */
export interface CodingAgentTransport {
  messages: Message[];
  isRunning?: boolean;
  setMessages(messages: Message[]): void;
  addMessage(message: Message): void;
  subscribe(subscriber: AgentSubscriber): { unsubscribe: () => void };
  runAgent(
    parameters?: RunAgentParameters,
    subscriber?: AgentSubscriber,
  ): Promise<unknown>;
  connectAgent(
    parameters?: RunAgentParameters,
    subscriber?: AgentSubscriber,
  ): Promise<unknown>;
  detachActiveRun(): Promise<void> | void;
  abortRun(): void;
}

export type CodingAgentTransportFactory = (
  config: ConnectableHttpAgentConfig,
) => CodingAgentTransport;

export interface PageDocumentTarget {
  visibilityState?: string;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface PageWindowTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface FrameScheduler {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame?(handle: number): void;
}

/**
 * Injectable platform seams. Every field has a production default: the real
 * `ConnectableHttpAgent` with the BFF URLs, global `fetch`, `document` /
 * `window` when present, and the browser rAF scheduler. `null` explicitly
 * disables a target or the scheduler (for example, to run in node with no
 * batching).
 */
export interface CodingAgentSessionStoreDeps {
  transport?: CodingAgentTransport | CodingAgentTransportFactory;
  fetch?: typeof fetch;
  document?: PageDocumentTarget | null;
  window?: PageWindowTarget | null;
  scheduler?: FrameScheduler | null;
}
