import type { Message } from "@ag-ui/client";
import { describeToolCall } from "./tool-summary";
import { safeStringify } from "./json";
import {
  assistantOriginId,
  type ReActCycle,
  type ReActCycleStep,
} from "./react-cycles";
import type { ToolCallGroup } from "./types";
import type { TurnChangedFile, TurnFilesMap } from "./turn-files";

export interface ProjectTranscriptArgs {
  messages: readonly Message[];
  toolErrors?: ReadonlyMap<string, true>;
  toolTimings?: ReadonlyMap<string, { startedAt: number; finishedAt?: number }>;
  turnFiles?: TurnFilesMap;
  isRunning: boolean;
  project?: string;
  enableResponseComments?: boolean;
}

export type TranscriptBlock =
  | { kind: "user"; id: string; message: Message }
  | { kind: "cycle"; id: string; cycle: ReActCycle }
  | {
      kind: "response";
      id: string;
      message: Message;
      commentTarget?: { turnNumber: number };
    };

export interface TranscriptProjection {
  readonly blocks: readonly TranscriptBlock[];
  /** Changed files resolved to the block that hosts their card. */
  readonly turnFilesByBlockId: ReadonlyMap<string, readonly TurnChangedFile[]>;
}

export const EMPTY_TRANSCRIPT_PROJECTION: TranscriptProjection = {
  blocks: [],
  turnFilesByBlockId: new Map(),
};

export interface AbandonedBranch {
  /** Index of the edited user block, or -1 when not editing a present message. */
  editedBlockIndex: number;
  /** First block of the dimmed suffix (blocks.length when nothing is abandoned). */
  abandonedStartIndex: number;
  /** True for every block in the abandoned suffix, including cycles. */
  isAbandoned: (blockIndex: number) => boolean;
  /** Visible message blocks (user + response) after the edited one. */
  discardedMessageCount: number;
}

function tryParse(s: string): unknown | undefined {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function stringContent(content: unknown): string {
  if (typeof content === "string") return content;
  return safeStringify(content ?? "");
}

function extractArgs(tc: { function?: { arguments?: string }; args?: unknown }): {
  raw: string;
  parsed: unknown;
} {
  const argString =
    typeof tc.function?.arguments === "string" ? tc.function.arguments : "";
  if (argString) {
    const parsed = tryParse(argString);
    return { raw: argString, parsed: parsed ?? argString };
  }
  if (tc.args !== undefined) {
    return { raw: safeStringify(tc.args), parsed: tc.args };
  }
  return { raw: "", parsed: undefined };
}

function contentText(message: Message): string {
  return typeof message.content === "string" ? message.content : "";
}

/**
 * Project AG-UI Messages into the transcript the Coding Agent UI renders in a
 * single pass: tool pairing, ReAct Cycles, response comment eligibility and
 * turn-files anchoring all resolve here, with no React or DOM dependency.
 */
export function projectTranscript(
  args: ProjectTranscriptArgs,
): TranscriptProjection {
  const {
    messages,
    toolErrors,
    toolTimings,
    turnFiles,
    isRunning,
    project,
    enableResponseComments = true,
  } = args;

  const blocks: TranscriptBlock[] = [];
  const lastBlockIdByAnchor = new Map<string, string>();
  const toolGroupsById = new Map<string, ToolCallGroup>();
  let cycle: ReActCycle | null = null;
  let turnNumber = 0;
  let candidateResponse: Extract<TranscriptBlock, { kind: "response" }> | null =
    null;

  const pushBlock = (block: TranscriptBlock) => {
    blocks.push(block);
    const anchorId =
      block.kind === "cycle" ? block.cycle.originMessageId : block.message.id;
    // Later blocks carrying the same Message own the turn-files card.
    lastBlockIdByAnchor.set(anchorId, block.id);
  };

  const flushCycle = () => {
    if (cycle && cycle.steps.length > 0) {
      pushBlock({ kind: "cycle", id: cycle.id, cycle });
    }
    cycle = null;
  };

  const appendStep = (originMessageId: string, step: ReActCycleStep) => {
    if (!cycle) {
      // Keyed by the step that opens the cycle: an assistant Message can open
      // two of them (its reasoning, then the tools it emitted with its text),
      // so the Message id alone would collide.
      const key = step.kind === "reasoning" ? `r:${step.id}` : `t:${step.id}`;
      cycle = { id: `cycle:${key}`, originMessageId, steps: [] };
    }
    cycle.originMessageId = originMessageId;
    cycle.steps.push(step);
  };

  const finishTurn = () => {
    if (candidateResponse && enableResponseComments) {
      candidateResponse.commentTarget = { turnNumber };
    }
    candidateResponse = null;
  };

  for (const message of messages) {
    if (message.role === "assistant") {
      const toolGroups: ToolCallGroup[] = (message.toolCalls ?? []).map(
        (tc) => {
          const { raw, parsed } = extractArgs(tc as never);
          const timing = toolTimings?.get(tc.id);
          const startedAt = timing?.startedAt;
          const finishedAt = timing?.finishedAt;
          const toolName = (tc.function?.name ?? tc.type ?? "tool") as string;
          const desc = describeToolCall(toolName, parsed, {
            project,
            rawArgs: raw,
          });
          const group: ToolCallGroup = {
            id: tc.id,
            name: toolName,
            args: raw,
            argsParsed: parsed,
            status: finishedAt
              ? toolErrors?.has(tc.id)
                ? "error"
                : "ok"
              : "running",
            startedAt,
            finishedAt,
            summary: desc.summary,
            summaryTitle: desc.title,
          };
          toolGroupsById.set(group.id, group);
          return group;
        },
      );

      if (contentText(message).trim().length > 0) {
        // The assistant addressed the user: the cycle is over before this text.
        flushCycle();
        const response: Extract<TranscriptBlock, { kind: "response" }> = {
          kind: "response",
          id: message.id,
          message,
        };
        pushBlock(response);
        if (turnNumber > 0) candidateResponse = response;
      }
      for (const group of toolGroups) {
        appendStep(message.id, { kind: "tool", id: group.id, group });
      }
      continue;
    }

    if (message.role === "tool") {
      const id = (message as Message & { toolCallId?: string }).toolCallId;
      const group = id ? toolGroupsById.get(id) : undefined;
      if (id && group) {
        group.result = stringContent(message.content);
        group.status = toolErrors?.has(id) ? "error" : "ok";
        const timing = toolTimings?.get(id);
        group.finishedAt = timing?.finishedAt;
        const desc = describeToolCall(group.name, group.argsParsed, {
          project,
          rawArgs: group.args,
          result: group.result,
          status: group.status,
        });
        group.summary = desc.summary;
        group.summaryTitle = desc.title;
      }
      // Orphan tool messages are dropped silently.
      continue;
    }

    if (message.role === "user") {
      finishTurn();
      turnNumber += 1;
      flushCycle();
      pushBlock({ kind: "user", id: message.id, message });
      continue;
    }

    if (message.role === "reasoning") {
      if (contentText(message).trim().length === 0) continue;
      appendStep(assistantOriginId(message.id), {
        kind: "reasoning",
        id: message.id,
        message,
      });
      continue;
    }
  }

  flushCycle();
  if (!isRunning) finishTurn();

  const turnFilesByBlockId = new Map<string, readonly TurnChangedFile[]>();
  if (turnFiles && turnFiles.size > 0) {
    for (const [messageId, files] of turnFiles) {
      const blockId = lastBlockIdByAnchor.get(messageId);
      if (blockId) turnFilesByBlockId.set(blockId, files);
    }
  }

  return { blocks, turnFilesByBlockId };
}

/**
 * Shared Abandoned Branch selection for Message Edit. Every block after the
 * edited user block is dimmed (cycles included); the discarded message count
 * that drives the banner counts only visible user/response message blocks.
 */
export function selectAbandonedBranch(
  projection: TranscriptProjection,
  editingMessageId: string | null | undefined,
): AbandonedBranch {
  const notEditing = (): AbandonedBranch => ({
    editedBlockIndex: -1,
    abandonedStartIndex: projection.blocks.length,
    isAbandoned: () => false,
    discardedMessageCount: 0,
  });
  if (!editingMessageId) return notEditing();

  const editedBlockIndex = projection.blocks.findIndex(
    (block) =>
      block.kind === "user" && block.message.id === editingMessageId,
  );
  if (editedBlockIndex < 0) return notEditing();

  const abandonedStartIndex = editedBlockIndex + 1;
  let discardedMessageCount = 0;
  for (let index = abandonedStartIndex; index < projection.blocks.length; index++) {
    const kind = projection.blocks[index]!.kind;
    if (kind === "user" || kind === "response") discardedMessageCount += 1;
  }

  return {
    editedBlockIndex,
    abandonedStartIndex,
    isAbandoned: (blockIndex) => blockIndex >= abandonedStartIndex,
    discardedMessageCount,
  };
}
