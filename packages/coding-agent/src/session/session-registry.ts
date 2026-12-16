import path from "node:path";
import { createAgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { getTraceLogger } from "tracing";
import type { ThinkingLevel } from "../runtime/gateway-catalog";
import { SessionEventLog } from "../agui/event-log";
import {
  type SessionEntry,
  assertSessionAccess,
  resolveProjectPath,
} from "./session-entry";
import { loadPrompts } from "../runtime/prompts";
import {
  resolveCodingAgentDir,
  resolveProjectsRoot,
  resolveSessionsDir,
} from "../runtime/paths";
import type { WorkerRuntimeConfig } from "../runtime/runtime-config";
import { makeCreateRuntime as defaultMakeCreateRuntime } from "../runtime/runtime-factory";
import { findSessionFile, resolveSessionDir } from "./session-file-lookup";
import { createSessionManager, openSessionManager } from "./message-identity";

export interface GetOrCreateSessionOptions {
  userId: string;
  project: string;
  sessionId?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel; // kept for backwards compat until b1 fully lands; ignored here after b1
}

type MakeCreateRuntime = typeof defaultMakeCreateRuntime;

export class SessionRegistry {
  private sessions = new Map<string, SessionEntry>();
  /**
   * In-flight cold resolves (disk load + runtime create) keyed by sessionId.
   * The run route, connect and the metadata readers can hit the same cold
   * session at nearly the same time; without this, each caller builds its own
   * Pi runtime and the loser is overwritten in `sessions` and never released.
   */
  private inflightResolves = new Map<string, { project: string; promise: Promise<SessionEntry> }>();
  private readonly makeCreateRuntime: MakeCreateRuntime;
  private readonly injectedRuntimeConfig: WorkerRuntimeConfig;

  constructor(
    makeCreateRuntime: MakeCreateRuntime = defaultMakeCreateRuntime,
    runtimeConfig: WorkerRuntimeConfig = {},
  ) {
    this.makeCreateRuntime = makeCreateRuntime;
    this.injectedRuntimeConfig = runtimeConfig;
  }

  /**
   * Frozen worker config of the owning Coding Agent Workspace (ADR 0017).
   * Standalone registries in tests inject a partial sandbox config; the path
   * resolvers then fall back to the active Environment bundle.
   */
  get runtimeConfig(): WorkerRuntimeConfig {
    return this.injectedRuntimeConfig;
  }

  get(sessionId: string, parentSessionId?: string): SessionEntry | undefined {
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    assertSessionAccess(entry, parentSessionId);
    return entry;
  }

  /** Raw get without access check (internal). */
  getRaw(sessionId: string): SessionEntry | undefined {
    return this.sessions.get(sessionId);
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  entries(): IterableIterator<SessionEntry> {
    return this.sessions.values();
  }

  delete(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  set(sessionId: string, entry: SessionEntry): void {
    this.sessions.set(sessionId, entry);
  }

  clear(): void {
    this.sessions.clear();
  }

  async loadSessionFromDisk(
    sessionId: string,
    project: string,
    modelId?: string,
    options?: {
      sessionsSubdir?: string;
      parentSessionId?: string;
      parentToolCallId?: string;
    },
  ): Promise<SessionEntry | undefined> {
    const log = getTraceLogger("worker");
    const cfg = this.runtimeConfig;
    const sessionsDir = resolveSessionsDir(cfg);
    const projectsRoot = resolveProjectsRoot(cfg);
    const cwd = resolveProjectPath(projectsRoot, project);
    loadPrompts(cwd, cfg);
    // Pi keys its transcript folder by this path: `SessionManager.create()` and
    // `SessionManager.list()` both resolve it as the cwd, so `subagents` gets its
    // own folder and never mixes with top-level Coding Agent Sessions.
    const sessionsScope = options?.sessionsSubdir
      ? path.join(sessionsDir, options.sessionsSubdir)
      : sessionsDir;

    log.info("session.load_disk_attempt", { sessionId });

    // Resolve the transcript by file name instead of listing the directory:
    // `SessionManager.list()` parses every JSONL file just to find one. The
    // timer covers lookup + open so it is comparable to that old path.
    const stopLookup = log.startTimer("session.load_disk_lookup", { sessionId });
    const sessionFile = await findSessionFile(sessionsScope, sessionId, resolveCodingAgentDir(cfg));

    if (!sessionFile) {
      stopLookup();
      log.warn("session.load_disk_not_found", { sessionId, sessionsScope });
      return undefined;
    }

    log.info("session.load_disk_found", { path: sessionFile });

    const sessionManager = openSessionManager(
      sessionFile,
      resolveSessionDir(sessionsScope, resolveCodingAgentDir(cfg)),
    );
    stopLookup();
    // `open()` silently starts a fresh session (with a new id) when the file
    // vanished or holds no header; never register that under the old id.
    if (sessionManager.getSessionId() !== sessionId) {
      log.warn("session.load_disk_id_mismatch", {
        sessionId,
        path: sessionFile,
        foundId: sessionManager.getSessionId(),
      });
      return undefined;
    }
    const createRuntime = this.makeCreateRuntime(modelId, {
      includeSubagentExtension: !options?.parentSessionId,
      runtimeConfig: cfg,
    });

    const stop = log.startTimer("session.runtime_create");
    const runtime = await createAgentSessionRuntime(createRuntime, {
      cwd,
      agentDir: resolveCodingAgentDir(cfg),
      sessionManager,
    });
    stop();

    const entry: SessionEntry = {
      sessionId,
      project,
      parentSessionId: options?.parentSessionId,
      parentToolCallId: options?.parentToolCallId,
      runtime,
      eventLog: new SessionEventLog(),
    };
    this.sessions.set(sessionId, entry);
    log.info("session.load_disk_done", { sessionId });
    return entry;
  }

  async resolveSessionEntry(options: GetOrCreateSessionOptions): Promise<SessionEntry> {
    const log = getTraceLogger("worker");

    const existing = options.sessionId ? this.sessions.get(options.sessionId) : undefined;

    if (existing && existing.project === options.project) {
      log.info("session.reuse", { sessionId: existing.sessionId });
      // b1: model/thinking no longer switched here; TurnRunner applies per-turn.
      // Keep seed logic for backwards compat test that expects guard before b1 is removed:
      // if caller still sends modelId with thinkingLevel via initializeSession, we intentionally no-op here.
      return existing;
    }

    // Single-flight over the cold path. The first caller owns it; concurrent
    // callers for the same session await its result instead of racing to
    // create a second runtime. A failure rejects every waiter with the same
    // error and the `finally` guarantees the map never retains the entry.
    if (options.sessionId) {
      const inflight = this.inflightResolves.get(options.sessionId);
      if (inflight && inflight.project === options.project) {
        log.info("session.resolve_inflight_join", { sessionId: options.sessionId });
        return inflight.promise;
      }
      const promise = this.resolveColdEntry(options).finally(() => {
        this.inflightResolves.delete(options.sessionId!);
      });
      this.inflightResolves.set(options.sessionId, { project: options.project, promise });
      return promise;
    }

    // No sessionId: each caller generates its own id, so there is nothing to
    // dedupe — every call is its own new session.
    return this.resolveColdEntry(options);
  }

  /** Cold path of `resolveSessionEntry`: disk load, then a fresh create. */
  private async resolveColdEntry(options: GetOrCreateSessionOptions): Promise<SessionEntry> {
    const log = getTraceLogger("worker");

    if (options.sessionId) {
      const loaded = await this.loadSessionFromDisk(
        options.sessionId,
        options.project,
        options.modelId,
      );
      if (loaded) return loaded;
    }

    const sessionId = options.sessionId ?? crypto.randomUUID();
    const cfg = this.runtimeConfig;
    const projectsRoot = resolveProjectsRoot(cfg);
    const cwd = resolveProjectPath(projectsRoot, options.project);

    loadPrompts(cwd, cfg);

    log.info("session.create", {
      sessionId,
      project: options.project,
      modelId: options.modelId,
    });

    const sessionsDir = resolveSessionsDir(cfg);
    const sessionManager = createSessionManager(
      sessionsDir,
      resolveSessionDir(sessionsDir, resolveCodingAgentDir(cfg)),
      { id: sessionId },
    );
    // Create path: an unknown modelId must fail the RPC instead of silently
    // running on Pi's default model. Reloads keep the tolerant path above.
    const createRuntime = this.makeCreateRuntime(options.modelId, {
      strictModel: true,
      runtimeConfig: cfg,
    });

    const stop = log.startTimer("session.runtime_create");
    const runtime = await createAgentSessionRuntime(createRuntime, {
      cwd,
      agentDir: resolveCodingAgentDir(cfg),
      sessionManager,
    });
    stop();

    // Loser guard: a direct `loadSessionFromDisk` (snapshot/messages readers)
    // may have registered an entry for this session while our runtime was
    // being built. Release the runtime we just built instead of abandoning it.
    const raced = this.sessions.get(sessionId);
    if (raced) {
      log.info("session.create_race_loser_released", { sessionId });
      runtime.session.dispose();
      return raced;
    }

    const entry: SessionEntry = {
      sessionId,
      project: options.project,
      runtime,
      eventLog: new SessionEventLog(),
    };
    this.sessions.set(sessionId, entry);
    return entry;
  }

  async getOrCreateSession(options: GetOrCreateSessionOptions): Promise<{ sessionId: string }> {
    const entry = await this.resolveSessionEntry(options);
    // b1: thinkingLevel no longer applied here; TurnRunner will apply per turn.
    return { sessionId: entry.sessionId };
  }

  async disposeSession(sessionId: string): Promise<void> {
    const log = getTraceLogger("worker");
    const entry = this.sessions.get(sessionId);
    if (entry) {
      log.info("session.dispose", { sessionId });
      entry.runtime.session.dispose();
      this.sessions.delete(sessionId);
    } else {
      log.warn("session.dispose_not_found", { sessionId });
    }
    const childIds = [...this.sessions.values()]
      .filter((candidate) => candidate.parentSessionId === sessionId)
      .map((candidate) => candidate.sessionId);
    for (const childId of childIds) {
      const child = this.sessions.get(childId);
      if (!child) continue;
      log.info("session.dispose_child", { sessionId: childId, parentSessionId: sessionId });
      child.runtime.session.dispose();
      this.sessions.delete(childId);
    }
  }
}

// The registry instance is owned by CodingAgentWorkspace as a private field
// (ADR 0017): there is no module-level singleton.
