import "server-only";
import { getTraceLogger } from "tracing";
import type {
  PromptSummary,
  SessionSummary,
  WorkerSessionSnapshot,
  WorkerSkill,
} from "coding-agent/client";
import { openWorkerClient } from "./worker";
import { authorizeCodingAgentSession } from "./session-auth";
import { isKnownModelId, type ThinkingLevel } from "@/lib/features/foundation-model/config";
import { fetchPublicModelCatalog } from "@/lib/infrastructure/ai/catalog";
import { listSessions, touchSession } from "@/lib/features/code/session-store";
import { SESSION_PICKER_LIMIT } from "@/lib/features/code/constants";
import type {
  CodingAgentBootstrap,
  CodingAgentCapabilities,
  SessionSnapshot,
} from "@/lib/features/code/types";
import type { CodingAgentSession } from "@/lib/infrastructure/db/schema";

export const EMPTY_BOOTSTRAP: CodingAgentBootstrap = {
  label: null,
  snapshot: null,
  modelId: null,
  thinking: null,
  skills: null,
  prompts: null,
  promptSessions: null,
};

/** Run a bootstrap fetch, degrading to null (fetch on the client) on failure. */
async function optional<T>(
  what: string,
  sessionId: string,
  load: () => Promise<T>,
): Promise<T | null> {
  try {
    return await load();
  } catch (err) {
    getTraceLogger("bridge").warn("page.bootstrap_degraded", {
      sessionId,
      what,
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function fetchWorkerSessionSnapshot(
  dbSession: CodingAgentSession,
): Promise<WorkerSessionSnapshot> {
  const client = openWorkerClient();
  return client.getSessionSnapshot({
    sessionId: dbSession.sessionId,
    project: dbSession.project,
  });
}

export interface LoadCodingAgentSnapshotArgs {
  userId: string;
  sessionId: string;
  /** Set for subagent sub-sessions: the parent app session id (access guard).
   * The parent must belong to the caller; its row decides the project. */
  parentSessionId?: string;
}

export type LoadCodingAgentSnapshotResult =
  | { ok: true; snapshot: WorkerSessionSnapshot }
  | { ok: false; reason: "not-found" };

/**
 * Authorize a coding-agent session and fetch its snapshot from the worker.
 *
 * The worker owns both the rendered message snapshot and its resume cursor
 * (`getSessionSnapshot` returns them as one atomic tuple); this only decides
 * who is allowed to ask. Shared by the `/snapshot` BFF route and the session
 * page's server render so both go through the very same authorization and the
 * very same RPC — SSR adds a second *caller*, never a second source of truth.
 */
export async function loadCodingAgentSnapshot({
  userId,
  sessionId,
  parentSessionId,
}: LoadCodingAgentSnapshotArgs): Promise<LoadCodingAgentSnapshotResult> {
  const access = await authorizeCodingAgentSession({
    userId,
    sessionId,
    parentSessionId,
  });
  if (access.outcome === "not-found") return { ok: false, reason: "not-found" };

  if (access.outcome === "subagent") {
    // Subagent sub-sessions never get a DB row (spec §4.4): they are served
    // through their owned parent, and the project comes from the parent's
    // row — never from the caller.
    const client = openWorkerClient();
    const snapshot = await client.getSessionSnapshot({
      sessionId,
      project: access.project,
      parentSessionId: access.parentSessionId,
    });
    return { ok: true, snapshot };
  }

  const snapshot = await fetchWorkerSessionSnapshot(access.session);
  await touchSession({ userId, sessionId });
  return { ok: true, snapshot };
}

/**
 * One reader per datum — every recovery route and the session page's server
 * render call the very same function, so the worker is asked once per datum
 * and the answer cannot drift between render and route.
 */

/**
 * The model a session runs with, reconciled against the Gateway catalog.
 *
 * The worker (Pi session) is the authority on which model a session uses.
 * The DB modelId is only the model the session was created with, used as a
 * fallback when the worker has no session material yet.
 *
 * With the single Gateway provider Pi's id is the catalog id: it is accepted
 * as-is if the catalog knows it; if not (worker not migrated yet, retired
 * model), it falls back to the session's persisted modelId when still present
 * in the catalog, or null otherwise so the UI picks its fallback model.
 */
export async function loadCodingAgentSessionModel(
  dbSession: CodingAgentSession,
): Promise<{ modelId: string | null }> {
  const client = openWorkerClient();
  const { model } = await client.getSessionModel({
    sessionId: dbSession.sessionId,
    project: dbSession.project,
  });
  const catalog = await fetchPublicModelCatalog();
  const modelId =
    (isKnownModelId(catalog, model?.modelId) ? model.modelId : undefined) ??
    (isKnownModelId(catalog, dbSession.modelId)
      ? dbSession.modelId
      : undefined) ??
    null;
  return { modelId };
}

/**
 * The thinking level a session last ran with, in the worker's own envelope
 * (`{ thinking }`). `thinking: null` means the worker has no session yet and
 * the UI keeps the catalog default for the selected model.
 */
export async function loadCodingAgentSessionThinking(dbSession: CodingAgentSession): Promise<{
  thinking: { level: string; levels: string[] } | null;
}> {
  const client = openWorkerClient();
  const { thinking } = await client.getSessionThinkingLevel({
    sessionId: dbSession.sessionId,
    project: dbSession.project,
  });
  return { thinking: thinking ?? null };
}

/**
 * The session's skills. The session is initialized first: the skills lookup
 * requires an active registry entry in the worker, so a cold session must be
 * materialized before it can answer.
 */
export async function loadCodingAgentSessionSkills(args: {
  userId: string;
  dbSession: CodingAgentSession;
}): Promise<{ skills: WorkerSkill[] }> {
  const { userId, dbSession } = args;
  const client = openWorkerClient();
  await client.initializeSession({
    userId,
    sessionId: dbSession.sessionId,
    project: dbSession.project,
  });
  return client.getSessionSkills({ sessionId: dbSession.sessionId });
}

/**
 * The session's prompts, paired with the labeled sessions of the same
 * project (the prompt form's session picker). Same initialization rule as
 * the skills reader.
 */
export async function loadCodingAgentSessionPrompts(args: {
  userId: string;
  dbSession: CodingAgentSession;
}): Promise<{ prompts: PromptSummary[]; sessions: SessionSummary[] }> {
  const { userId, dbSession } = args;
  const client = openWorkerClient();
  await client.initializeSession({
    userId,
    sessionId: dbSession.sessionId,
    project: dbSession.project,
  });
  const { prompts } = await client.getSessionPrompts({
    sessionId: dbSession.sessionId,
  });
  const { sessions } = await listSessions({
    userId,
    project: dbSession.project,
    limit: SESSION_PICKER_LIMIT,
  });
  return {
    prompts,
    sessions: sessions.map((s) => ({ sessionId: s.sessionId, label: s.label })),
  };
}

/**
 * The bootstrap's thinking shape: the worker envelope's level, or null when
 * the session has never run — an answer, so the client keeps the catalog
 * default instead of asking again.
 */
async function readSessionThinking(
  dbSession: CodingAgentSession,
): Promise<{ level: ThinkingLevel | null }> {
  const { thinking: loaded } = await loadCodingAgentSessionThinking(dbSession);
  return { level: (loaded?.level as ThinkingLevel | undefined) ?? null };
}

/** The metadata profile both the bootstrap and the capabilities route read,
 * before each shapes it into its own envelope. Every field is the degraded
 * `optional(...)` result: null when its reader failed. */
interface SessionProfile {
  model: { modelId: string | null } | null;
  thinking: { level: ThinkingLevel | null } | null;
  skills: WorkerSkill[] | null;
  promptsAndSessions: Awaited<ReturnType<typeof loadCodingAgentSessionPrompts>> | null;
}

/**
 * The one profile read shared by `loadCodingAgentBootstrap` and
 * `loadCodingAgentSessionCapabilities`: model and thinking always run, and
 * `loadSkillsAndPrompts` decides whether the skills/prompts readers run at
 * all. The bootstrap passes its materialization gate
 * (`snapshot.cursor != null`); the capabilities variant passes `true` — it
 * exists precisely because the client is missing an answer, so materializing
 * the session is the point (single-flight makes concurrent initializations
 * safe).
 */
async function readSessionProfile(
  args: { userId: string; sessionId: string; dbSession: CodingAgentSession },
  loadSkillsAndPrompts: boolean,
): Promise<SessionProfile> {
  const { userId, sessionId, dbSession } = args;
  const [model, thinking, skills, promptsAndSessions] = await Promise.all([
    optional("model", sessionId, () => loadCodingAgentSessionModel(dbSession)),
    optional("thinking", sessionId, () => readSessionThinking(dbSession)),
    loadSkillsAndPrompts
      ? optional("skills", sessionId, async () => {
          const { skills: loaded } = await loadCodingAgentSessionSkills({
            userId,
            dbSession,
          });
          return loaded;
        })
      : Promise.resolve(null),
    loadSkillsAndPrompts
      ? optional("prompts", sessionId, () =>
          loadCodingAgentSessionPrompts({ userId, dbSession }),
        )
      : Promise.resolve(null),
  ]);
  return { model, thinking, skills, promptsAndSessions };
}

/**
 * Load the whole opening state of a session for the server render.
 *
 * The browser used to discover this in three waves: the snapshot, then the
 * model, then skills and prompts (which the UI holds back until the snapshot
 * lands). Here the same calls run against the worker over the local network,
 * and only the first wave is sequential — fetching the snapshot rehydrates the
 * session in the worker, so everything after it is an in-memory lookup and can
 * go in parallel.
 *
 * Each piece is fetched through `optional`, so a single failing RPC costs that
 * one field, not the page.
 */
export async function loadCodingAgentBootstrap(params: {
  userId: string;
  sessionId: string;
}): Promise<CodingAgentBootstrap> {
  const { userId, sessionId } = params;
  const access = await authorizeCodingAgentSession({ userId, sessionId });
  if (access.outcome !== "owner") return EMPTY_BOOTSTRAP;
  const dbSession = access.session;

  const snapshot = await optional("snapshot", sessionId, () =>
    fetchWorkerSessionSnapshot(dbSession),
  );
  // A brand-new session not yet materialized in the worker has cursor === null;
  // getSessionSkills / getSessionPrompts require an active registry entry and
  // throw "Session not found" otherwise, so the profile read gates those two
  // readers on materialization.
  const isSessionMaterialized = snapshot?.cursor != null;

  const { model, thinking, skills, promptsAndSessions } = await readSessionProfile(
    { userId, sessionId, dbSession },
    isSessionMaterialized,
  );

  // Recording the visit must never be the reason a page fails to render.
  await optional("touch", sessionId, () => touchSession({ userId, sessionId }));

  return {
    label: dbSession.label,
    // The worker types its messages loosely (`role: string`); this is the same
    // unchecked boundary cast the client makes on the /snapshot response.
    snapshot: (snapshot as SessionSnapshot | null) ?? null,
    modelId: model ?? null,
    thinking,
    skills,
    prompts: promptsAndSessions?.prompts ?? null,
    promptSessions: promptsAndSessions?.sessions ?? null,
  };
}

/**
 * Load the session's metadata profile — model, thinking level, skills and
 * prompts — the way the server render does, for the one recovery route the
 * client uses when the render could not resolve something (D3).
 *
 * Unlike the bootstrap this does not gate the skills/prompts readers on a
 * materialized session: a recovery route runs because the client is missing
 * an answer, and materializing the session to produce it is exactly what the
 * deleted per-datum routes did (single-flight makes concurrent
 * initializations safe). Each datum degrades to null on its own, so one
 * failing RPC costs that field, not the request.
 */
export async function loadCodingAgentSessionCapabilities(params: {
  userId: string;
  sessionId: string;
}): Promise<CodingAgentCapabilities | null> {
  const { userId, sessionId } = params;
  const access = await authorizeCodingAgentSession({ userId, sessionId });
  if (access.outcome !== "owner") return null;
  const dbSession = access.session;

  const { model, thinking, skills, promptsAndSessions } = await readSessionProfile(
    { userId, sessionId, dbSession },
    true,
  );

  return {
    model,
    thinking,
    skills: skills ?? null,
    prompts: promptsAndSessions?.prompts ?? null,
    promptSessions: promptsAndSessions?.sessions ?? null,
  };
}
