import type { Message } from "@ag-ui/client";
import type {
  PromptSummary,
  SessionSummary,
  WorkerSkill,
} from "coding-agent/client";
import type {
  CommentThread,
  PendingQueues,
  TurnChangedFile,
} from "coding-agent/protocol";
import type { ThinkingLevel } from "@/lib/features/foundation-model/config";

/**
 * The worker's two queue lists in one value. Single pending message in v1: at
 * most one entry across both lists is ever armed. The declaration is the wire
 * protocol's (`coding-agent/protocol`, ADR 0016) — snapshots, RPC results and
 * the hook all reuse it instead of repeating the literal.
 */
export type { PendingQueues };

/** Position in a session's AG-UI event log; seq is meaningful only per epoch. */
export interface SessionCursor {
  epoch: string;
  seq: number;
}

/**
 * A session's conversation and the exact event-log boundary it represents.
 *
 * The worker produces the two together (`getSessionSnapshot`), and they are
 * only safe to use together: the messages are what has been finalized, and the
 * cursor is where a stream must resume so the still-partial tail arrives
 * exactly once.
 */
export interface SessionSnapshot {
  messages: Message[];
  cursor: SessionCursor | null;
  running: boolean;
  /**
   * Surviving queued text from the worker (ticket 04 rehydration source).
   * Optional: absent when the worker predates the pending field or the
   * fetch failed — the hook treats absence as "nothing armed" and the
   * queue-update event stays the source of truth afterwards.
   */
  pending?: PendingQueues;
  /**
   * Per-turn changed files persisted in the Pi session on the active branch,
   * keyed by the anchored `assistantMessageId`. Optional for rollout
   * compatibility with older workers.
   */
  turnFiles?: Record<string, TurnChangedFile[]>;
  /**
   * Comment threads projected from the active branch by the worker. Optional
   * for rollout compatibility with older workers.
   */
  commentThreads?: CommentThread[];
  /** Thread ids included in the currently running Turn (empty when idle). */
  activeTurnThreadIds?: string[];
}

/**
 * Everything the session page resolves during the server render.
 *
 * Lives here rather than next to its loader so client components can name the
 * type without importing a `server-only` module.
 *
 * Every field is nullable and null always means the same thing: the server
 * could not produce it, so the matching client hook should fetch it the way it
 * always did. Server rendering is an optimization, never a requirement — a
 * worker that is slow, restarting, or unreachable degrades to client-side
 * loading instead of failing the page.
 */
export interface CodingAgentBootstrap {
  /** Stored session label; `null` before the first prompt gives it one. */
  label: string | null;
  snapshot: SessionSnapshot | null;
  /**
   * Two states that must not be confused: `null` means the server never got an
   * answer (ask again on the client), while `{ modelId: null }` means it did
   * and the session genuinely has no model yet — the UI goes to its fallback
   * model without asking again.
   */
  modelId: { modelId: string | null } | null;
  /**
   * Same convention: `null` means the server never got an answer, while
   * `{ level: null }` means it did and the session has never run.
   */
  thinking: { level: ThinkingLevel | null } | null;
  skills: WorkerSkill[] | null;
  prompts: PromptSummary[] | null;
  /** Sibling sessions offered by the prompt form's session picker. */
  promptSessions: SessionSummary[] | null;
}

/**
 * The session's metadata profile, without the snapshot: the same four data
 * the bootstrap resolves, in the shape the capabilities route and the client
 * hook exchange. Every field is nullable with the bootstrap's convention:
 * `null` = the server could not resolve it (the client hook treats it as a
 * failed fetch), an answer — even an empty one — is an answer.
 */
export interface CodingAgentCapabilities {
  model: { modelId: string | null } | null;
  thinking: { level: ThinkingLevel | null } | null;
  skills: WorkerSkill[] | null;
  prompts: PromptSummary[] | null;
  promptSessions: SessionSummary[] | null;
}

/**
 * The session fields the listings need: the sidebar rows and the Session
 * History rows. A structural subset of the stored session, so both the
 * server action and a test fixture can satisfy it.
 */
export interface CodingAgentSessionListing {
  id: string;
  sessionId: string;
  label: string | null;
  updatedAt: Date;
}

export type ToolCallStatus = "running" | "ok" | "error";

export interface ToolCallGroup {
  id: string;
  name: string;
  args: string;
  argsParsed?: unknown;
  result?: string;
  status: ToolCallStatus;
  startedAt?: number;
  finishedAt?: number;
  summary: string;
  summaryTitle?: string;
}

