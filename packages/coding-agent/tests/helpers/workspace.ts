import type { WorkerRuntimeConfig } from "../../src/runtime/runtime-config";
import { createRpcMethods } from "../../src/transports/rpc-methods";
import { createCodingAgentWorkspace } from "../../src/workspace/create-coding-agent-workspace";

/**
 * One workspace per test suite (ADR 0017): the RPC table is bound to that
 * instance and the test owns its own session registry, catalog and ModelRuntime.
 * No module-level reset hooks are needed — a new workspace starts empty.
 *
 * Pass a `createTestWorkerContext().workerConfig` for a real sandbox; the
 * default resolves the Test Environment bundle (no I/O until a model is read).
 */
export function createTestWorkspace(config: WorkerRuntimeConfig = {}) {
  const workspace = createCodingAgentWorkspace(config);
  return { workspace, methods: createRpcMethods(workspace) };
}
