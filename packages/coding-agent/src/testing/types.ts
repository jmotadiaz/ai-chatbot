/**
 * Wire-shaped types of the Worker protocol that the testing toolkit needs.
 *
 * The protocol itself is declared once, by `../protocol` (ADR 0016). A scenario
 * only adds what is specific to *answering* an RPC: the transport it arrived on
 * and the bytes that leave. Nothing here imports `node:*` or MSW.
 */

import type { RpcRequest, RpcResponse } from "../protocol";

/** Headers as received by the Node server or by an MSW handler. */
export type WorkerHeaders = Record<string, string | string[] | undefined>;

/**
 * One ndjson frame of a prompt/reconnect stream: the exact text the worker
 * writes (`JSON.stringify(logged event)` plus its newline) and its optional
 * pacing. Pacing only affects the streaming rendering.
 */
export interface WorkerStreamFrame {
  text: string;
  delayMs?: number;
}

/** A logged AG-UI event as it travels on the wire (`{ epoch?, seq, event }`). */
export interface LoggedStreamEvent {
  epoch?: string;
  seq: number;
  event: { type: string; [key: string]: unknown };
}

/** One request that reached a scenario, exactly as the transport received it. */
export interface WorkerScenarioRequest {
  /** HTTP method of the request. */
  method: string;
  /** Request path; `/rpc` is the only route the worker serves. */
  path: string;
  headers: WorkerHeaders;
  /** Raw request body, exactly as it travelled. */
  body: string;
}

/**
 * A recorded request plus its parsed JSON-RPC envelope: what a responder sees
 * and what a consumer audits through `scenario.requests`.
 */
export interface ParsedWorkerRequest extends WorkerScenarioRequest {
  /** Parsed JSON-RPC envelope; `null` when the body is not a JSON-RPC object. */
  rpc: RpcRequest | null;
  /** Request id when it could be determined; `null` otherwise. */
  id: number | null;
}

/**
 * A responder's description of the answer, before framing: what the worker
 * *means*, never the bytes it writes. `renderReply` turns it into the bytes
 * (status from the seam's single code→status table, envelope, headers).
 */
export type WorkerScenarioReply =
  | { kind: "result"; result: unknown }
  | { kind: "error"; code: number; message: string }
  | {
      kind: "stream";
      frames: readonly WorkerStreamFrame[];
      /**
       * Invoked when the consumer closes the stream without reading it to the
       * end (a detached turn, a closed tab). The scenario's promise that a run
       * stream is consumed-or-cancelled becomes observable here, because the
       * consumer's `cancel()` is otherwise invisible from outside the process.
       */
      onCancel?: () => void;
    };

/** Responder of one RPC method. `params` is the request's own `params`. */
export type WorkerScenarioResponder = (
  params: unknown,
  request: ParsedWorkerRequest,
) => WorkerScenarioReply | Promise<WorkerScenarioReply>;

/** Transport-neutral outcome of one dispatch: the bytes and their status. */
export type WorkerScenarioResult =
  | {
      kind: "json";
      status: number;
      headers: Record<string, string>;
      body: RpcResponse;
    }
  | {
      kind: "text";
      status: number;
      headers: Record<string, string>;
      body: string;
    }
  | {
      kind: "stream";
      status: number;
      headers: Record<string, string>;
      frames: WorkerStreamFrame[];
      onCancel?: () => void;
    };

/**
 * Pure dispatcher shared by the MSW handlers and (from ticket 07) the standalone
 * scenario server. Both transports pass the raw body and the received headers.
 */
export type WorkerScenarioDispatch = (
  request: WorkerScenarioRequest,
) => Promise<WorkerScenarioResult>;

/** Convenience projection of a recorded request, for assertions. */
export interface WorkerRpcCall {
  method: string;
  params: unknown;
  id: number | null;
}
