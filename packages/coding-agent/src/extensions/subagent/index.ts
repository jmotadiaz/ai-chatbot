import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SubagentRunner } from "../../subagent/subagent-types";
import { buildSubagentToolDescription } from "./description";

const SubagentParams = Type.Object({
  task: Type.String({ description: "Self-contained task prompt for the subagent" }),
  description: Type.Optional(
    Type.String({ description: "Short label for UI display" }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "provider/model-id for the subagent; defaults to this session's model",
    }),
  ),
  cwd: Type.Optional(
    Type.String({
      description:
        "Working directory for the subagent, inside the project root (e.g. a git worktree). Defaults to this session's cwd",
    }),
  ),
  agent: Type.Optional(Type.String({ description: "RESERVED — do not use" })),
});

export interface SubagentExtensionDeps {
  /** The workspace's dispatch method, injected by the boot-time factory. */
  runner: SubagentRunner;
  /** Labels of the synced Gateway catalog, injected for the tool description. */
  models: string[];
}

/**
 * Thin shell over the workspace's runSubagent(): all logic lives in
 * `src/workspace/` so it stays unit-testable. This extension runs in the
 * worker's module graph as a named `extensionFactories` entry, so the runner
 * and the synced catalog are injected by the factory closure — no `globalThis`
 * bridge and no second jiti copy of the session state. Child sessions are
 * created without this factory (structural anti-recursion, spec §4.2).
 */
export default function registerSubagentExtension(
  pi: ExtensionAPI,
  deps: SubagentExtensionDeps,
): void {
  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: buildSubagentToolDescription(deps.models),
    parameters: SubagentParams,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      if (params.agent !== undefined) {
        return {
          content: [
            {
              type: "text" as const,
              text: "The 'agent' param is reserved for a future agent-definition format and is not supported.",
            },
          ],
          details: { reserved: true },
          isError: true,
        };
      }
      const parentSessionId = ctx.sessionManager.getSessionId();
      return deps.runner(parentSessionId, toolCallId, params, signal);
    },
  });
}
