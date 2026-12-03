/**
 * Subagent dispatch contract shared by the Coding Agent Workspace and the
 * in-process `subagent` extension.
 *
 * Pure types, no runtime state: the former `globalThis` bridge was deleted when
 * first-party extensions moved into the worker's own module graph (ticket 02).
 * The workspace now injects its `runSubagent` method through a boot-time
 * extension factory closure instead of publishing it process-wide.
 */

export interface SubagentRunParams {
  task: string;
  description?: string;
  model?: string;
  cwd?: string;
}

export interface SubagentDetails {
  subSessionId: string;
  parentSessionId: string;
  parentToolCallId: string;
  description?: string;
}

export interface SubagentRunResult {
  content: Array<{ type: "text"; text: string }>;
  details: SubagentDetails;
  isError?: boolean;
}

export type SubagentRunner = (
  parentSessionId: string,
  toolCallId: string,
  params: SubagentRunParams,
  signal?: AbortSignal,
) => Promise<SubagentRunResult>;
