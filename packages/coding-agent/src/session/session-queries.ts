import type { ThinkingLevel } from "../runtime/gateway-catalog";
import { getTraceLogger as getWorkerLogger } from "tracing";
import { ensureEventLog } from "./session-entry";
import type { Cursor } from "../agui/event-log";
import {
  COMMENT_THREAD_RESOLVED_CUSTOM_TYPE,
  findSubagentSessionIdInBranch,
  projectBranchTranscript,
} from "../agui/branch-transcript-projector";
import { getProjectPrompts, resolveProjectPrompt, type PromptSummary } from "../runtime/prompts";
import { resolveProjectsRoot } from "../runtime/paths";
import { sessionCwd } from "./session-entry";
import type { SessionRegistry } from "./session-registry";
import { ConflictError, SessionNotFoundError } from "../protocol";
import { COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE } from "./comment-threads";

export interface CodingAgentSkill {
  name: string;
  description: string;
}

export interface SessionStatus {
  running: boolean;
}

/**
 * HTTP-border cursor: same shape as the event log's `Cursor` (single
 * source of truth); the session snapshot emits it and connectToSession
 * consumes it back.
 */
export type SessionCursor = Cursor;

import { readPendingQueues, type PendingQueues } from "./pending-queues";
import type { CommentThread, TurnChangedFile } from "../protocol";
import { getActiveTurnComments } from "../extensions/comment-threads/index";
export type { PendingQueues };

export interface SessionSnapshot {
  messages: Array<any>;
  cursor: SessionCursor | null;
  running: boolean;
  /**
   * Surviving queued text, read live from the Pi session. The chip's
   * rehydration source (ticket 04): a reload with a pending follow-up
   * restores it from here, and queue-update events keep it in sync after.
   * Empty when nothing is armed.
   */
  pending: PendingQueues;
  /**
   * Per-turn changed files projected from persisted `custom("turn_files")`
   * entries on the active branch, keyed by the anchored `assistantMessageId`.
   * JSON-serializable plain object (never a `Map`); optional for rollout
   * compatibility with older workers.
   */
  turnFiles?: Record<string, TurnChangedFile[]>;
  /** Comment threads projected from the active branch (optional for old workers). */
  commentThreads?: CommentThread[];
  /** Thread ids included in the currently running Turn (empty when idle). */
  activeTurnThreadIds?: string[];
}


export class SessionQueries {
  constructor(private readonly registry: SessionRegistry) {}

  private sessionProjectCwd(sessionId: string): string {
    const entry = this.registry.getRaw(sessionId);
    if (!entry) throw new SessionNotFoundError();
    const cwd = sessionCwd(entry, resolveProjectsRoot(this.registry.runtimeConfig));
    if (!cwd) throw new SessionNotFoundError();
    return cwd;
  }

  async resolveSessionEntry(
    sessionId: string,
    project?: string,
    parentSessionId?: string,
  ) {
    const log = getWorkerLogger("worker");
    let entry = this.registry.get(sessionId, parentSessionId);

    if (!entry && project) {
      log.info("session.messages_load_disk", { sessionId });
      const loaded = await this.registry.loadSessionFromDisk(
        sessionId,
        project,
        undefined,
        parentSessionId ? { sessionsSubdir: "subagents", parentSessionId } : undefined,
      );
      if (loaded) {
        entry = loaded;
      }
    }

    return entry;
  }

  async getSessionMessages(
    sessionId: string,
    project?: string,
    parentSessionId?: string,
  ): Promise<Array<any>> {
    const log = getWorkerLogger("worker");
    const entry = await this.resolveSessionEntry(sessionId, project, parentSessionId);

    if (!entry) {
      log.info("session.messages_not_found", { sessionId });
      return [];
    }

    return projectBranchTranscript(entry.runtime.session).messages;
  }

  getSessionSkills(sessionId: string): CodingAgentSkill[] {
    const entry = this.registry.getRaw(sessionId);
    if (!entry) {
      throw new SessionNotFoundError();
    }
    return entry.runtime.session.resourceLoader
      .getSkills()
      .skills.map(({ name, description }) => ({ name, description }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getSessionPrompts(sessionId: string): PromptSummary[] {
    return getProjectPrompts(this.sessionProjectCwd(sessionId));
  }

  resolvePrompt(
    sessionId: string,
    promptName: string,
    values: Record<string, string>,
  ): { text: string } {
    return resolveProjectPrompt(this.sessionProjectCwd(sessionId), promptName, values);
  }

  async getSessionModel(
    sessionId: string,
    project?: string,
  ): Promise<{ providerId: string; modelId: string } | null> {
    const log = getWorkerLogger("worker");
    let entry = this.registry.getRaw(sessionId);

    if (!entry && project) {
      log.info("session.model_load_disk", { sessionId });
      entry = await this.registry.loadSessionFromDisk(sessionId, project);
    }

    if (!entry) {
      log.info("session.model_not_found", { sessionId });
      return null;
    }

    const model = entry.runtime.session.model;
    if (!model) return null;
    return { providerId: model.provider, modelId: model.id };
  }

  async getSessionThinkingLevel(
    sessionId: string,
    project?: string,
  ): Promise<{ level: ThinkingLevel; levels: ThinkingLevel[] } | null> {
    const log = getWorkerLogger("worker");
    let entry = this.registry.getRaw(sessionId);

    if (!entry && project) {
      log.info("session.thinking_level_load_disk", { sessionId });
      entry = await this.registry.loadSessionFromDisk(sessionId, project);
    }

    if (!entry) {
      log.info("session.thinking_level_not_found", { sessionId });
      return null;
    }

    const session = entry.runtime.session;
    return {
      level: session.thinkingLevel,
      levels: session.getAvailableThinkingLevels(),
    };
  }

  async getSessionStatus(sessionId: string, parentSessionId?: string): Promise<SessionStatus> {
    const log = getWorkerLogger("worker");
    const entry = this.registry.get(sessionId, parentSessionId);
    if (!entry) {
      log.info("session.status_not_found", { sessionId });
      return { running: false };
    }
    if (entry.runtime.session.isStreaming) {
      return { running: true };
    }
    return { running: false };
  }

  async getSessionSnapshot(
    sessionId: string,
    project?: string,
    parentSessionId?: string,
  ): Promise<SessionSnapshot> {
    const log = getWorkerLogger("worker");
    const entry = await this.resolveSessionEntry(sessionId, project, parentSessionId);
    if (!entry) {
      log.info("session.messages_not_found", { sessionId });
      return {
        messages: [],
        cursor: null,
        running: false,
        pending: { steering: [], followUp: [] },
        turnFiles: {},
        commentThreads: [],
        activeTurnThreadIds: [],
      };
    }

    const { messages, turnFiles, commentThreads } = projectBranchTranscript(
      entry.runtime.session,
    );
    const eventLog = ensureEventLog(entry);
    const seq = entry.snapshotCursorSeq ?? eventLog.lastSeq;
    const activeComments = getActiveTurnComments(
      entry.runtime.session.sessionManager,
    );
    return {
      messages,
      cursor: { epoch: eventLog.epoch, seq },
      running: entry.runtime.session.isStreaming || !!entry.activeRun,
      pending: readPendingQueues(entry.runtime.session),
      turnFiles,
      commentThreads,
      activeTurnThreadIds: activeComments
        ? Array.from(activeComments.pendingByThreadId)
        : [],
    };
  }

  async setCommentThreadResolved(
    sessionId: string,
    threadId: string,
    resolved: boolean,
    project?: string,
  ): Promise<{ threadId: string; resolved: boolean }> {
    const log = getWorkerLogger("worker");
    const entry = await this.resolveSessionEntry(sessionId, project);
    if (!entry) {
      log.info("session.comment_thread_resolved_not_found", { sessionId, threadId });
      throw new SessionNotFoundError();
    }
    const session = entry.runtime.session;
    if (session.isStreaming || entry.activeRun) {
      log.warn("session.comment_thread_resolved_busy", { sessionId, threadId });
      throw new ConflictError(COMMENT_THREAD_RESOLVE_CONFLICT_MESSAGE);
    }
    const { commentThreads } = projectBranchTranscript(session);
    if (!commentThreads.some((thread) => thread.id === threadId)) {
      log.info("session.comment_thread_not_found", { sessionId, threadId });
      throw new SessionNotFoundError(
        `Comment thread "${threadId}" not found in the active session branch`,
      );
    }
    session.sessionManager.appendCustomEntry(
      COMMENT_THREAD_RESOLVED_CUSTOM_TYPE,
      { threadId, resolved },
    );
    log.info("session.comment_thread_resolved", { sessionId, threadId, resolved });
    return { threadId, resolved };
  }

  async getSubagentSessionForToolCall(
    parentSessionId: string,
    toolCallId: string,
  ): Promise<{ subSessionId: string }> {
    const log = getWorkerLogger("worker");
    const parent = this.registry.getRaw(parentSessionId);
    if (!parent) {
      log.info("subagent.lookup_parent_not_found", { parentSessionId, toolCallId });
      throw new SessionNotFoundError("Parent session not found");
    }

    const registered = [...this.registry.entries()].find(
      (e) => e.parentSessionId === parentSessionId && e.parentToolCallId === toolCallId,
    );
    if (registered) {
      return { subSessionId: registered.sessionId };
    }

    const subSessionId = findSubagentSessionIdInBranch(parent.runtime.session, toolCallId);
    if (!subSessionId) {
      log.info("subagent.lookup_not_found", { parentSessionId, toolCallId });
      throw new SessionNotFoundError("Subagent session not found for tool call");
    }

    const rehydrated = await this.registry.loadSessionFromDisk(
      subSessionId,
      parent.project,
      undefined,
      {
        sessionsSubdir: "subagents",
        parentSessionId,
        parentToolCallId: toolCallId,
      },
    );
    if (!rehydrated) {
      log.info("subagent.lookup_rehydrate_failed", { parentSessionId, toolCallId, subSessionId });
      throw new SessionNotFoundError("Subagent session not found for tool call");
    }
    return { subSessionId: rehydrated.sessionId };
  }
}
