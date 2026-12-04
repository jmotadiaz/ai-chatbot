/**
 * The Coding Agent Bridge — the chatbot server's single door to the Coding
 * Agent Worker (server-only).
 *
 * Everything the 21 `/api/agent/code` routes and `actions.ts` used to resolve
 * on their own lives here:
 *
 * - `authorizeSession` — the one ownership decision for a session (owner,
 *   Subagent of an owned parent, or not found), with the owner's DB row
 *   riding along.
 * - `openWorkerClient` — the one construction of the worker client.
 * - `resolveRunRequest` / `labelFromFirstPrompt` — what a run needs before it
 *   reaches the worker, decided once.
 * - One reader per datum (`loadCodingAgentSnapshot`, `...SessionModel`,
 *   `...SessionThinking`, `...SessionSkills`, `...SessionPrompts`), shared by
 *   the server render and the matching route.
 * - `loadCodingAgentBootstrap` — the session page's server-render composition.
 * - `loadCodingAgentSessionCapabilities` — the metadata profile (model,
 *   thinking, skills, prompts) behind the one recovery route, using the very
 *   same readers the render uses.
 * - `handleQueuePost` — the transport shared by the four queue routes
 *   (follow-up, steer, clear-queue, cancel).
 */
export { openWorkerClient } from "./worker";
export {
  authorizeCodingAgentSession as authorizeSession,
  type CodingAgentSessionAccess,
} from "@/lib/features/code/session-auth";
export {
  resolveRunRequest,
  labelFromFirstPrompt,
  type ResolvedRunRequest,
} from "./run-request";export {
  EMPTY_BOOTSTRAP,
  loadCodingAgentSnapshot,
  loadCodingAgentBootstrap,
  loadCodingAgentSessionModel,
  loadCodingAgentSessionThinking,
  loadCodingAgentSessionSkills,
  loadCodingAgentSessionPrompts,
  loadCodingAgentSessionCapabilities,
  type LoadCodingAgentSnapshotArgs,
  type LoadCodingAgentSnapshotResult,
} from "./session-data";
export { handleQueuePost, type QueueRouteKind } from "./queue";
