/**
 * Standalone Node HTTP server transport of the Worker testing toolkit.
 *
 * The only module of the package allowed to import `node:http`. It consumes the
 * very same scenario dispatcher the MSW adapter consumes
 * (`createWorkerHandlers(scenario.handle)` ↔
 * `startWorkerScenarioServer(scenario.handle)`), so a scenario answers the same
 * bytes over a real socket as it does in-process: the status of an error still
 * comes from `rpcErrorHttpStatus` and the ndjson framing is the same
 * `WorkerScenarioResult`.
 *
 * Why a real server exists at all: MSW intercepts `fetch` inside ONE process, so
 * it cannot answer a request issued by another one. The Playwright suite drives
 * the Chatbot's Next server, whose BFF calls the worker over a real socket; the
 * Test Environment therefore points `codingAgentWorkerUrl` at this server
 * (ADR 0016 §4).
 *
 * The caller owns the lifetime: bind it in the run's global setup, close it in
 * the global teardown, and never start one for every test (the consumer's
 * scenario is one process-wide double, exactly like the Mock Gateway).
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { NDJSON_CONTENT_TYPE } from "./fixtures";
import type {
  WorkerScenarioDispatch,
  WorkerScenarioRequest,
  WorkerScenarioResult,
  WorkerStreamFrame,
} from "./types";

export interface WorkerScenarioServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

export interface StartWorkerScenarioServerOptions {
  /** Ephemeral port when omitted (`0`). */
  port?: number;
  host?: string;
}

interface StreamControl {
  aborted: boolean;
  wait(ms: number): Promise<void>;
  cancel(): void;
}

/** Pacing that `close()` and a client disconnect can interrupt. */
function createStreamControl(timers: Set<NodeJS.Timeout>): StreamControl {
  const pending = new Set<() => void>();
  const control: StreamControl = {
    aborted: false,
    wait(ms: number): Promise<void> {
      if (control.aborted || ms <= 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          pending.delete(cancel);
          resolve();
        }, ms);
        const cancel = () => {
          clearTimeout(timer);
          timers.delete(timer);
          pending.delete(cancel);
          resolve();
        };
        timers.add(timer);
        pending.add(cancel);
      });
    },
    cancel() {
      control.aborted = true;
      for (const cancel of [...pending]) cancel();
    },
  };
  return control;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * The path the dispatcher sees: the request line's pathname, without the query
 * string. The worker serves exactly one route and the dispatcher matches it by
 * suffix (a consumer may mount the worker behind the Chatbot's origin), so
 * `/rpc?probe=1` must still look like `/rpc`.
 */
function pathOf(req: IncomingMessage): string {
  const url = req.url ?? "/";
  const queryIndex = url.indexOf("?");
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string>,
): void {
  res.writeHead(status, headers);
  res.end(body);
}

/**
 * Writes the frames one at a time, honouring their pacing. A consumer that
 * disconnects mid-stream (a detached turn, a closed tab, a reload) stops the
 * pacing at once and reports it through `onCancel`, which is how a scenario's
 * promise that a run stream is consumed-or-cancelled becomes observable over a
 * real socket.
 */
async function writeStream(
  res: ServerResponse,
  result: Extract<WorkerScenarioResult, { kind: "stream" }>,
  timers: Set<NodeJS.Timeout>,
  active: Set<StreamControl>,
): Promise<void> {
  const control = createStreamControl(timers);
  active.add(control);
  let finished = false;
  res.on("close", () => {
    active.delete(control);
    if (finished) return;
    finished = true;
    control.cancel();
    result.onCancel?.();
  });

  res.writeHead(result.status, {
    ...result.headers,
    "Content-Type": NDJSON_CONTENT_TYPE,
  });
  // Chunked, frame by frame: a consumer that reads the first frame must not
  // wait for the pacing of the rest (that is what makes `delayMs` observable).
  res.flushHeaders?.();

  try {
    for (const frame of result.frames as readonly WorkerStreamFrame[]) {
      if (control.aborted) return;
      const delayMs = frame.delayMs ?? 0;
      if (delayMs > 0) await control.wait(delayMs);
      if (control.aborted || res.destroyed || res.writableEnded) return;
      res.write(frame.text);
    }
    if (!res.destroyed && !res.writableEnded) res.end();
  } finally {
    finished = true;
    active.delete(control);
  }
}

/**
 * Starts a server that answers the scenario dispatcher on a real socket. The
 * port is ephemeral unless requested; the caller owns the lifetime.
 */
export async function startWorkerScenarioServer(
  dispatch: WorkerScenarioDispatch,
  options: StartWorkerScenarioServerOptions = {},
): Promise<WorkerScenarioServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;

  const timers = new Set<NodeJS.Timeout>();
  const active = new Set<StreamControl>();
  let closed = false;
  let closing: Promise<void> | undefined;

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // A client aborting a stream emits 'error' on the response: the stream is
    // over, not the server.
    res.on("error", () => {});
    try {
      const body = await readBody(req);
      if (closed) {
        res.destroy();
        return;
      }
      const request: WorkerScenarioRequest = {
        method: req.method ?? "GET",
        path: pathOf(req),
        headers: req.headers,
        body,
      };
      const result = await dispatch(request);
      if (result.kind === "json") {
        writeJson(res, result.status, JSON.stringify(result.body), result.headers);
        return;
      }
      if (result.kind === "text") {
        writeJson(res, result.status, result.body, result.headers);
        return;
      }
      await writeStream(res, result, timers, active);
    } catch {
      if (res.destroyed || res.writableEnded) return;
      // A transport that cannot render the scenario is a toolkit bug, not a
      // wire condition: say so instead of hanging the caller.
      writeJson(res, 500, "Worker scenario server failed to answer", {
        "Content-Type": "text/plain",
      });
    }
  }

  const server = createServer((req, res) => {
    void serve(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : requestedPort;

  return {
    port,
    url: `http://${host}:${port}`,
    close(): Promise<void> {
      if (closing) return closing;
      closing = (async () => {
        closed = true;
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        for (const control of [...active]) control.cancel();
        active.clear();
        const stopped = new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
        await stopped;
      })();
      return closing;
    },
  };
}
