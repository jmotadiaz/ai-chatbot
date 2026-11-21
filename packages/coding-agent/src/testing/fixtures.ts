/**
 * Pure fixtures and rendering of the Worker testing toolkit.
 *
 * No Node built-ins and no MSW: every transport adapter renders the same
 * `WorkerScenarioResult`, so an answer produced by the MSW handlers and one
 * produced by the standalone scenario server (ticket 07) are the same bytes.
 *
 * The status of an error response is never declared here: it comes from the
 * seam's single code→status table (`rpcErrorHttpStatus`), so a scenario can
 * never disagree with the transport about what a `409` means.
 */

import { AguiEventType } from "../agui/agui-event";
import { rpcErrorHttpStatus, type RpcResponse } from "../protocol";
import type {
  WorkerScenarioReply,
  WorkerScenarioResult,
  WorkerStreamFrame,
} from "./types";

/** The only route the worker serves. */
export const RPC_PATH = "/rpc";

export const JSON_CONTENT_TYPE = "application/json";
export const NDJSON_CONTENT_TYPE = "application/x-ndjson";

/** The epoch a fixture stream is stamped with (a worker incarnation). */
export const FIXTURE_EPOCH = "fixture-epoch";

export function jsonHeaders(): Record<string, string> {
  return { "Content-Type": JSON_CONTENT_TYPE };
}

export function ndjsonHeaders(): Record<string, string> {
  return { "Content-Type": NDJSON_CONTENT_TYPE };
}

/** HTTP status the seam guarantees for an error code. */
export function expectedHttpStatus(reply: WorkerScenarioReply): number {
  if (reply.kind === "result" || reply.kind === "stream") return 200;
  return rpcErrorHttpStatus(reply.code);
}

/** Renders one responder reply as the bytes the worker writes for it. */
export function renderReply(
  id: number | null,
  reply: WorkerScenarioReply,
): WorkerScenarioResult {
  switch (reply.kind) {
    case "result": {
      const body: RpcResponse = { jsonrpc: "2.0", id, result: reply.result };
      return { kind: "json", status: 200, headers: jsonHeaders(), body };
    }
    case "error": {
      const body: RpcResponse = {
        jsonrpc: "2.0",
        id,
        error: { code: reply.code, message: reply.message },
      };
      return {
        kind: "json",
        status: expectedHttpStatus(reply),
        headers: jsonHeaders(),
        body,
      };
    }
    case "stream":
      return {
        kind: "stream",
        status: 200,
        headers: ndjsonHeaders(),
        frames: [...reply.frames],
        onCancel: reply.onCancel,
      };
  }
}

// ---------------------------------------------------------------------------
// Reply constructors (what a responder returns)
// ---------------------------------------------------------------------------

export function rpcResult(result: unknown): WorkerScenarioReply {
  return { kind: "result", result };
}

/**
 * A worker failure, rendered with the HTTP status its code implies
 * (`rpcErrorHttpStatus`) — a pre-stream failure keeps its real status.
 */
export function rpcErrorReply(code: number, message: string): WorkerScenarioReply {
  return { kind: "error", code, message };
}

/**
 * A run stream, optionally observed for cancellation. Pass a
 * `createCancelTracker()`'s `onCancel` when the test asserts that the consumer
 * closed the stream instead of reading it (a detached turn).
 */
export function rpcStream(
  frames: readonly WorkerStreamFrame[],
  options: { onCancel?: () => void } = {},
): WorkerScenarioReply {
  return { kind: "stream", frames, onCancel: options.onCancel };
}

/**
 * Observes a consumer closing a reply stream. `whenCancelled` resolves once the
 * consumer calls `cancel()`; the frames and pacing are otherwise unaffected.
 */
export interface CancelTracker {
  readonly cancelled: boolean;
  readonly whenCancelled: Promise<void>;
  readonly onCancel: () => void;
}

export function createCancelTracker(): CancelTracker {
  let cancelled = false;
  let settle: (() => void) | undefined;
  const whenCancelled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    get cancelled() {
      return cancelled;
    },
    whenCancelled,
    onCancel() {
      if (cancelled) return;
      cancelled = true;
      settle?.();
    },
  };
}

// ---------------------------------------------------------------------------
// Stream frames (ndjson of logged AG-UI events)
// ---------------------------------------------------------------------------

export interface FrameOptions {
  /** First sequence number to stamp. Defaults to 1. */
  startSeq?: number;
  epoch?: string;
  /** Pacing of every frame in this batch. */
  delayMs?: number;
}

/** Renders logged AG-UI events as the worker's ndjson frames, seq-stamped. */
export function loggedFrames(
  events: ReadonlyArray<{ type: string; [key: string]: unknown }>,
  options: FrameOptions = {},
): WorkerStreamFrame[] {
  const epoch = options.epoch ?? FIXTURE_EPOCH;
  let seq = options.startSeq ?? 1;
  return events.map((event) => {
    const frame: WorkerStreamFrame = {
      text: `${JSON.stringify({ epoch, seq, event })}\n`,
    };
    if (options.delayMs !== undefined) frame.delayMs = options.delayMs;
    seq += 1;
    return frame;
  });
}

/** Concatenated text of a frame list: the body of an unpaced stream. */
export function framesText(frames: readonly WorkerStreamFrame[]): string {
  return frames.map((frame) => frame.text).join("");
}

// ---------------------------------------------------------------------------
// AG-UI event fixtures (the shapes the worker's translator emits)
// ---------------------------------------------------------------------------

const timestamp = 1_700_000_000_000;

/**
 * A happy run that executes one tool and answers with text. The event sequence
 * mirrors what the worker's translator emits for it: `RUN_STARTED`, the run's
 * `MESSAGES_SNAPSHOT`, the tool step and its result, the assistant text chunk,
 * the step's end and `RUN_FINISHED`.
 */
export function happyRunWithToolsEvents(options: {
  threadId: string;
  runId: string;
  toolCallId?: string;
  toolName?: string;
  text?: string;
}): Array<{ type: string; [key: string]: unknown }> {
  const toolCallId = options.toolCallId ?? "tool-call-1";
  const toolName = options.toolName ?? "bash";
  return [
    {
      type: AguiEventType.RUN_STARTED,
      threadId: options.threadId,
      runId: options.runId,
      timestamp,
    },
    {
      type: AguiEventType.MESSAGES_SNAPSHOT,
      messages: [{ id: "u1", role: "user", content: "list the files" }],
      timestamp,
    },
    {
      type: AguiEventType.STEP_STARTED,
      stepName: `tool:${toolName}:${toolCallId}`,
      timestamp,
    },
    {
      type: AguiEventType.TOOL_CALL_RESULT,
      messageId: `tool-result-${toolCallId}`,
      toolCallId,
      role: "tool",
      content: "README.md",
      timestamp,
    },
    {
      type: AguiEventType.STEP_FINISHED,
      stepName: `tool:${toolName}:${toolCallId}`,
      timestamp,
    },
    {
      type: AguiEventType.TEXT_MESSAGE_CHUNK,
      messageId: "assistant-1",
      role: "assistant",
      delta: options.text ?? "There is one file.",
      timestamp,
    },
    {
      type: AguiEventType.RUN_FINISHED,
      threadId: options.threadId,
      runId: options.runId,
      timestamp,
    },
  ];
}

/** The frames of `happyRunWithToolsEvents`, seq-stamped. */
export function happyRunWithToolsFrames(
  options: { threadId?: string; runId?: string; startSeq?: number; delayMs?: number } = {},
): WorkerStreamFrame[] {
  return loggedFrames(
    happyRunWithToolsEvents({
      threadId: options.threadId ?? "fixture-session",
      runId: options.runId ?? "fixture-run",
    }),
    { startSeq: options.startSeq, delayMs: options.delayMs },
  );
}

/**
 * A reconnect replay: the run's prelude (`RUN_STARTED`) plus one assistant text
 * chunk and the terminal event. `cursorSeq` is the seq the client resumed from,
 * so the first frame is stamped `cursorSeq` (the prelude does not advance the
 * cursor) and the terminal frame carries the latest seq.
 */
export function replayFrames(options: {
  threadId?: string;
  runId?: string;
  cursorSeq?: number;
  epoch?: string;
} = {}): WorkerStreamFrame[] {
  const threadId = options.threadId ?? "fixture-session";
  const runId = options.runId ?? "fixture-run";
  const cursorSeq = options.cursorSeq ?? 0;
  return loggedFrames(
    [
      {
        type: AguiEventType.RUN_STARTED,
        threadId,
        runId,
        timestamp,
      },
      {
        type: AguiEventType.TEXT_MESSAGE_CHUNK,
        messageId: "assistant-1",
        role: "assistant",
        delta: "replayed output",
        timestamp,
      },
      {
        type: AguiEventType.RUN_FINISHED,
        threadId,
        runId,
        timestamp,
      },
    ],
    { startSeq: cursorSeq, epoch: options.epoch },
  );
}
