import path from "node:path";
import { existsSync, mkdirSync, statSync } from "node:fs";
import {
  createAgentSessionRuntime,
  SessionManager,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { getTraceLogger } from "tracing";
import {
  GATEWAY_PROVIDER_ID,
  GatewayCatalog,
  type ThinkingLevel,
} from "../runtime/gateway-catalog";
import { SessionEventLog, type Cursor } from "../agui/event-log";
import type { PendingQueues } from "../session/pending-queues";
import { WorkerModelRuntime } from "../runtime/model-runtime";
import {
  resolveCodingAgentDir,
  resolveProjectsRoot,
  resolveSessionsDir,
} from "../runtime/paths";
import type {
  GatewayRuntimeConfig,
  WorkerRuntimeConfig,
} from "../runtime/runtime-config";
import { startTurnCollector } from "../session/turn-collector";
import type {
  SubagentRunParams,
  SubagentDetails,
  SubagentRunResult,
} from "../subagent/subagent-types";
import { SessionRegistry } from "../session/session-registry";
import { TurnRunner } from "../session/turn-runner";
import { SessionQueries } from "../session/session-queries";
import type { PromptSummary } from "../runtime/prompts";
import { resolveProjectPath } from "../session/session-entry";
import { resolveSessionDir } from "../session/session-file-lookup";
import { makeCreateRuntime } from "../runtime/runtime-factory";
import { createExtensionFactories } from "./extension-factories";

/**
 * The one boot-time instance that owns the Coding Agent Worker's state (ADR 0017).
 *
 * Its resolved `WorkerRuntimeConfig` is frozen, so nothing downstream can
 * change the Environment's paths or credentials mid-process. The Gateway model
 * catalog, the shared `ModelRuntime`, the session registry and Subagent
 * dispatch all live here instead of at module scope. Construct it only through
 * `createCodingAgentWorkspace()`.
 *
 * This is instance scope, NOT a per-session object: sessions come and go, the
 * workspace lives as long as the worker process.
 */
export class CodingAgentWorkspace {
  /** Frozen, fully resolved config of the active Environment. */
  readonly config: Readonly<Required<WorkerRuntimeConfig>>;
  /** Catalog snapshot: cold-start sync on first use, hot reload on every read (ADR 0010). */
  readonly catalog: GatewayCatalog;
  /** The single `ModelRuntime` shared by every session, parent and child. */
  readonly models: WorkerModelRuntime;
  /** Named in-process factories capturing this instance, built once at boot. */
  readonly extensionFactories: readonly InlineExtension[];

  private readonly createRuntime: typeof makeCreateRuntime;
  private readonly sessionRegistry: SessionRegistry;
  private readonly turnRunner: TurnRunner;
  private readonly queries: SessionQueries;

  constructor(config: Required<WorkerRuntimeConfig>) {
    this.config = Object.freeze({ ...config });
    const gatewayConfig: Required<GatewayRuntimeConfig> = {
      gatewayUrl: this.config.gatewayUrl,
      apiKey: this.config.apiKey,
      modelsJsonPath: this.config.modelsJsonPath,
      authJsonPath: this.config.authJsonPath,
    };
    this.catalog = new GatewayCatalog(gatewayConfig);
    this.models = new WorkerModelRuntime(gatewayConfig, this.catalog);
    // Boot-time closures: the five first-party extensions capture this instance
    // and receive its paths, synced catalog and Subagent runner by injection.
    this.extensionFactories = createExtensionFactories(this);

    // The one runtime-factory seam shared by the registry and runSubagent, so
    // parents, disk reloads and child sessions all assemble their per-session
    // factory list from this workspace.
    this.createRuntime = (modelId, options) =>
      makeCreateRuntime(modelId, {
        ...options,
        runtimeConfig: this.config,
        getModelRuntime: () => this.models.get(),
        extensionFactories: this.extensionFactories,
      });
    this.sessionRegistry = new SessionRegistry(this.createRuntime, this.config);
    this.turnRunner = new TurnRunner(this.sessionRegistry);
    this.queries = new SessionQueries(this.sessionRegistry);
  }

  /**
   * Read-only view of the private registry for the transport's test doubles.
   * Production callers go through the RPC methods below, never through this.
   */
  getSessionRegistry(): SessionRegistry {
    return this.sessionRegistry;
  }

  // --- RPC handlers (moved from the dissolved session-manager facade) --------

  async getOrCreateSession(
    options: GetOrCreateSessionOptions,
  ): Promise<{ sessionId: string }> {
    return this.sessionRegistry.getOrCreateSession(options);
  }

  // sendPrompt now carries modelId/thinkingLevel as turn config (b1)
  // Keep backward compat: callers may pass runId as string, or omit model/thinking.
  // New callers pass modelId/thinkingLevel via options object or as extra args.
  // `branchFromMessageId` marks a Message Edit: the turn rewinds to that message
  // before prompting (ADR 0015).
  async sendPrompt(
    sessionId: string,
    prompt: string,
    messages?: SnapshotMessage[],
    runId: string = crypto.randomUUID(),
    modelIdOrOptions?: string | SendPromptOptions,
    thinkingLevel?: ThinkingLevel,
  ): Promise<ReadableStream<Uint8Array>> {
    let modelId: string | undefined;
    let level: ThinkingLevel | undefined;
    let branchFromMessageId: string | undefined;
    if (typeof modelIdOrOptions === "string") {
      modelId = modelIdOrOptions;
      level = thinkingLevel;
    } else if (modelIdOrOptions && typeof modelIdOrOptions === "object") {
      modelId = modelIdOrOptions.modelId;
      level = modelIdOrOptions.thinkingLevel;
      branchFromMessageId = modelIdOrOptions.branchFromMessageId;
    }
    return this.turnRunner.sendPrompt(sessionId, prompt, messages, runId, {
      modelId,
      thinkingLevel: level,
      branchFromMessageId,
    });
  }

  async getSessionMessages(
    sessionId: string,
    project?: string,
    parentSessionId?: string,
  ): Promise<Array<any>> {
    return this.queries.getSessionMessages(sessionId, project, parentSessionId);
  }

  getSessionSkills(sessionId: string): CodingAgentSkill[] {
    return this.queries.getSessionSkills(sessionId);
  }

  getSessionPrompts(sessionId: string): PromptSummary[] {
    return this.queries.getSessionPrompts(sessionId);
  }

  resolvePrompt(
    sessionId: string,
    promptName: string,
    values: Record<string, string>,
  ): { text: string } {
    return this.queries.resolvePrompt(sessionId, promptName, values);
  }

  /**
   * Hot reload of the Model Catalog (ADR 0010): re-sync from the Gateway on
   * every availability read so a model published in `config.yaml` shows up
   * without a worker restart. In-flight deduped; on Gateway failure it keeps
   * the last good catalog and answers with it. Reads the workspace's own
   * catalog/runtime, never a process-wide config (ADR 0017).
   */
  async getAvailableModels(): Promise<
    Array<{ providerId: string; modelId: string; label: string; levels: ThinkingLevel[] }>
  > {
    const log = getTraceLogger("worker");
    log.info("models.fetch");
    await this.models.refresh();
    // Availability refresh on the shared ModelRuntime: file-backed catalog
    // (allowModelNetwork: false) filtered by configured auth — the semantic
    // equivalent of the pre-0.80.8 `ModelRegistry.getAvailable()`. The snapshot
    // variant is NOT used here: with `refreshOnCreate: false` it is empty until
    // the first availability refresh, which getAvailable() performs locally.
    const available = await (await this.models.get()).getAvailable();
    // Thinking levels come from the workspace's synced Gateway catalog snapshot
    // (model id = catalog id), not from Pi's thinkingLevelMap: the catalog is the
    // shared source of truth with the chatbot's Model Picker.
    const catalogById = new Map(
      this.catalog.entries.map((entry) => [entry.id, entry]),
    );
    const filtered = available
      .filter((model) => model.provider === GATEWAY_PROVIDER_ID)
      .map((model) => ({
        providerId: model.provider,
        modelId: model.id,
        label: `${model.provider}/${model.id}`,
        levels: levelsFor(catalogById.get(model.id), model.reasoning),
      }));
    log.info("models.result", { count: filtered.length });
    return filtered;
  }

  async getSessionModel(
    sessionId: string,
    project?: string,
  ): Promise<{ providerId: string; modelId: string } | null> {
    return this.queries.getSessionModel(sessionId, project);
  }

  async getSessionThinkingLevel(
    sessionId: string,
    project?: string,
  ): Promise<{ level: ThinkingLevel; levels: ThinkingLevel[] } | null> {
    return this.queries.getSessionThinkingLevel(sessionId, project);
  }

  async disposeSession(sessionId: string): Promise<void> {
    return this.sessionRegistry.disposeSession(sessionId);
  }

  async getSessionStatus(
    sessionId: string,
    parentSessionId?: string,
  ): Promise<SessionStatus> {
    return this.queries.getSessionStatus(sessionId, parentSessionId);
  }

  async getSessionSnapshot(
    sessionId: string,
    project?: string,
    parentSessionId?: string,
  ): Promise<SessionSnapshot> {
    return this.queries.getSessionSnapshot(sessionId, project, parentSessionId);
  }

  async connectToSession(
    sessionId: string,
    cursor: Cursor,
    parentSessionId?: string,
  ): Promise<ReadableStream<Uint8Array>> {
    return this.turnRunner.connectToSession(sessionId, cursor, parentSessionId);
  }

  async cancelRun(sessionId: string): Promise<{
    cancelled: boolean;
    cleared: PendingQueues;
  }> {
    return this.turnRunner.cancelRun(sessionId);
  }

  async followUp(
    sessionId: string,
    text: string,
  ): Promise<{
    queued: boolean;
    pending: PendingQueues;
  }> {
    return this.turnRunner.followUp(sessionId, text);
  }

  async clearQueue(sessionId: string): Promise<{
    cleared: PendingQueues;
    pending: PendingQueues;
  }> {
    return this.turnRunner.clearQueue(sessionId);
  }

  async steer(
    sessionId: string,
    text: string,
  ): Promise<{
    steered: boolean;
    cleared: PendingQueues;
    pending: PendingQueues;
  }> {
    return this.turnRunner.steer(sessionId, text);
  }

  async getSubagentSessionForToolCall(
    parentSessionId: string,
    toolCallId: string,
  ): Promise<{ subSessionId: string }> {
    return this.queries.getSubagentSessionForToolCall(parentSessionId, toolCallId);
  }

  // --- Subagent dispatch and its helpers (moved, not rewritten) --------------

  resolveSubagentCwd(
    projectCwd: string,
    cwdParam?: string,
  ): { ok: true; cwd: string } | { ok: false; error: string } {
    if (!cwdParam) return { ok: true, cwd: projectCwd };
    const resolved = path.resolve(projectCwd, cwdParam);
    const rel = path.relative(projectCwd, resolved);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      return { ok: false, error: `cwd must resolve inside the project root: ${cwdParam}` };
    }
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      return { ok: false, error: `cwd is not an existing directory: ${cwdParam}` };
    }
    return { ok: true, cwd: resolved };
  }

  resolveSubagentModelId(
    parentModel: { provider: string; id: string } | undefined,
    available: string[],
    modelParam?: string,
  ): { ok: true; modelId?: string } | { ok: false; error: string } {
    if (!modelParam) {
      return { ok: true, modelId: parentModel ? `${parentModel.provider}/${parentModel.id}` : undefined };
    }
    if (available.includes(modelParam)) return { ok: true, modelId: modelParam };
    return {
      ok: false,
      error: `Unknown model "${modelParam}". Available models: ${available.join(", ")}`,
    };
  }

  ensureSubagentSessionsDir(sessionsDir: string): string {
    const dir = path.join(sessionsDir, "subagents");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    return dir;
  }

  async runSubagent(
    parentSessionId: string,
    toolCallId: string,
    params: SubagentRunParams,
    signal?: AbortSignal,
  ): Promise<SubagentRunResult> {
    const log = getTraceLogger("worker");
    const cfg = this.config;
    const parent = this.sessionRegistry.getRaw(parentSessionId);
    if (!parent) throw new Error(`Parent session not found for session ${parentSessionId}`);

    const failedDetails = (): SubagentDetails => ({
      subSessionId: "",
      parentSessionId: parent.sessionId,
      parentToolCallId: toolCallId,
      description: params.description,
    });
    const errorResult = (error: string): SubagentRunResult => ({
      content: [{ type: "text", text: error }],
      details: failedDetails(),
      isError: true,
    });

    const projectsRoot = resolveProjectsRoot(cfg);
    const parentCwd = resolveProjectPath(projectsRoot, parent.project);

    const cwdResult = this.resolveSubagentCwd(parentCwd, params.cwd);
    if (!cwdResult.ok) return errorResult(cwdResult.error);

    // The child reads the same catalog as the parent: the workspace's frozen
    // config, not a process-wide one.
    const available = (await this.getAvailableModels()).map((m) => m.label);
    const modelResult = this.resolveSubagentModelId(
      parent.runtime.session.model,
      available,
      params.model,
    );
    if (!modelResult.ok) return errorResult(modelResult.error);

    const subSessionId = crypto.randomUUID();
    const subagentDir = this.ensureSubagentSessionsDir(resolveSessionsDir(cfg));
    const sessionManager = SessionManager.create(
      subagentDir,
      resolveSessionDir(subagentDir, resolveCodingAgentDir(cfg)),
      { id: subSessionId },
    );
    const createRuntime = this.createRuntime(modelResult.modelId, {
      includeSubagentExtension: false,
    });

    const stop = log.startTimer("subagent.runtime_create");
    const runtime = await createAgentSessionRuntime(createRuntime, {
      cwd: cwdResult.cwd,
      agentDir: resolveCodingAgentDir(cfg),
      sessionManager,
    });
    stop();

    const entry = {
      sessionId: subSessionId,
      project: parent.project,
      parentSessionId: parent.sessionId,
      parentToolCallId: toolCallId,
      runtime,
      eventLog: new SessionEventLog(),
    };
    this.sessionRegistry.set(subSessionId, entry);

    const runId = crypto.randomUUID();
    const onAbort = () => {
      void runtime.session.abort();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    log.info("subagent.dispatch", {
      subSessionId,
      parentSessionId: parent.sessionId,
      parentToolCallId: toolCallId,
      cwd: cwdResult.cwd,
      modelId: modelResult.modelId,
    });

    const makeDetails = (): SubagentDetails => ({
      subSessionId,
      parentSessionId: parent.sessionId,
      parentToolCallId: toolCallId,
      description: params.description,
    });

    // One collector per turn, shared with the parent Turn. The dedicated
    // Subagent view starts from getSessionSnapshot, so a MESSAGES_SNAPSHOT in
    // the run log would be redundant; the option is fixed here, at
    // instantiation. The collector owns `session.prompt`, so a throw also
    // closes this log with RUN_ERROR.
    const collector = startTurnCollector({
      entry,
      runId,
      prompt: params.task,
      emitMessagesSnapshot: false,
      expandPrompt: false,
      trackClientMessages: false,
      turnBaseline: null,
    });

    try {
      const outcome = await collector.finished;
      if (outcome.status === "error") throw outcome.error;
      const text = lastAssistantText(runtime.session.messages);
      return {
        content: [{ type: "text", text: signal?.aborted ? `[aborted] ${text}` : text || "(subagent produced no text output)" }],
        details: makeDetails(),
      };
    } catch (err) {
      log.error("subagent.failed", { subSessionId, error: String(err) });
      return {
        content: [{ type: "text", text: `Subagent failed: ${String(err)}` }],
        details: makeDetails(),
        isError: true,
      };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      collector.stop();
    }
  }
}

// --- Types and helpers moved with the dissolved facade ----------------------

export interface CodingAgentSkill {
  name: string;
  description: string;
}

export interface GetOrCreateSessionOptions {
  userId: string;
  project: string;
  sessionId?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
}

export interface SendPromptOptions {
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  branchFromMessageId?: string;
}

interface SnapshotMessage {
  id?: string;
  role: string;
  content?: unknown;
  toolCalls?: unknown;
  toolCallId?: string;
  name?: string;
}

export interface SessionStatus {
  running: boolean;
}
/** HTTP-border cursor: same shape as the event log's `Cursor`. */
export type SessionCursor = Cursor;
export interface SessionSnapshot {
  messages: Array<any>;
  cursor: SessionCursor | null;
  running: boolean;
  pending: PendingQueues;
}

/** Fallback for a model the synced Gateway catalog does not describe (should not happen: the models.json is built from that same catalog). */
const FALLBACK_REASONING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

/**
 * Levels exposed for a Pi model: the synced Gateway catalog's
 * `thinkingLevels` (model id = catalog id), with "off" always available —
 * for a non-reasoning model it is the only level. Mirrors what Pi's runtime
 * derives from the models.json `thinkingLevelMap` built by
 * `buildThinkingLevelMap`, so the workspace and the session agree.
 */
function levelsFor(
  entry: { reasoning: boolean; thinkingLevels: ThinkingLevel[] } | undefined,
  reasoning: boolean,
): ThinkingLevel[] {
  if (!entry) return reasoning ? FALLBACK_REASONING_LEVELS : ["off"];
  if (!entry.reasoning) return ["off"];
  return entry.thinkingLevels.includes("off")
    ? [...entry.thinkingLevels]
    : ["off", ...entry.thinkingLevels];
}

function lastAssistantText(messages: ReadonlyArray<any>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "assistant") continue;
    if (typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content
        .filter((c: any) => c?.type === "text")
        .map((c: any) => c.text ?? "")
        .join("\n");
    }
    return "";
  }
  return "";
}
