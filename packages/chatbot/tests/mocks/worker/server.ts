/**
 * Canonical Coding Agent Worker of the Test Environment (ADR 0016 §4) — it
 * stands in for the real worker at `codingAgentWorkerUrl`
 * (`http://localhost:3017` in the frozen Test bundle).
 *
 * It replaces the in-app `worker-stub` route that used to live under
 * `app/(chat)/api/agent/code/`: that route could not be reached the way the
 * production seam is (the Next server had to fetch itself) and it answered a
 * hand-written subset of the protocol — unknown methods `404`, `id` always `1`,
 * no `pending` in the snapshot, no error framing at all. Here the answers come
 * from the provider's scenario toolkit, the same dispatcher the Chatbot's unit
 * tests drive through MSW, served on a real socket.
 *
 * This module is the chatbot's composition root for the double: it binds the
 * consumer-owned profile (`./profile.ts`) to the toolkit scenario and owns the
 * canonical `:3017` process lifecycle. The protocol (reply rendering, statuses,
 * ndjson framing, the HTTP server) belongs to `coding-agent/testing`.
 *
 * The port is outside every range the stop scripts own otherwise: `pnpm
 * stop:dev` frees `3000`/`3016` and `pnpm stop:test` frees `3001` plus this
 * `3017` (`packages/chatbot/package.json`), never the production `8085`/`3015`.
 */

import { createWorkerScenario, type WorkerScenario } from "coding-agent/testing";
import {
  startWorkerScenarioServer,
  type WorkerScenarioServer,
} from "coding-agent/testing/server";
import { RpcErrorCode } from "coding-agent/protocol";
import { e2eWorkerResponders } from "./profile";

export {
  ARTIFACT_NAME,
  COMMENT_REPLY_PREFIX,
  COMMENT_SUMMARY_TEXT,
  CURSOR_EPOCH_MISMATCH,
  HELLO_TEXT,
  LIST_FILES_TOOL_CALLS,
  LONG_TASK_MARKER,
  LONG_TASK_TEXT,
  MESSAGE_EDIT_REJECTED,
  RESTART_RECOVERY_TEXT,
} from "./profile";

export const WORKER_SCENARIO_PORT = 3017;

/**
 * The scenario `:3017` serves. Exported so a debugger can inspect the recorded
 * `calls`/`requests` of a manual run; the Playwright journeys assert on what
 * the browser shows, never on this array (it belongs to another process).
 */
export const workerScenario: WorkerScenario = createWorkerScenario({
  responders: e2eWorkerResponders(),
});

// ---------------------------------------------------------------------------
// Canonical `:3017` process lifecycle (chatbot-owned)
// ---------------------------------------------------------------------------

export interface WorkerScenarioHandle {
  port: number;
  /** false if the port already had a scenario server and it was reused. */
  started: boolean;
}

let running: { server: WorkerScenarioServer; port: number } | undefined;

const probeTimeoutMs = 500;
const ensureTimeoutMs = 10_000;

/**
 * Is a Coding Agent Worker (this scenario or the real one — the probe speaks
 * the seam's own protocol) already listening on the port?
 *
 * The probe is a malformed body on `POST /rpc`: the worker's parse failure is
 * `400` with `-32700`, it is answered before any responder runs, and — unlike a
 * real RPC — it records nothing, so probing never perturbs a journey. Anything
 * else listening there fails the check and surfaces as a real error instead of
 * being silently reused.
 */
export async function isWorkerScenarioServerAlive(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "probe",
      signal: AbortSignal.timeout(probeTimeoutMs),
    });
    if (response.status !== 400) return false;
    const body = (await response.json()) as { error?: { code?: number } };
    return body.error?.code === RpcErrorCode.PARSE_ERROR;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Guarantees a scenario server listening on `port`, idempotent and safe against
 * concurrent processes:
 * 1. if this process already has one, it reuses it;
 * 2. if ANOTHER process already serves a worker there (protocol probe), it
 *    reuses it — a second Playwright run would otherwise fight for the port;
 * 3. otherwise it listens on the port; if it loses the race (`EADDRINUSE`), it
 *    waits for the winner to be probeable and reuses it.
 */
export async function ensureWorkerScenarioServer(
  options: { port?: number } = {},
): Promise<WorkerScenarioHandle> {
  const port = options.port ?? WORKER_SCENARIO_PORT;
  if (running?.port === port) return { port, started: false };

  if (await isWorkerScenarioServerAlive(port)) return { port, started: false };

  const deadline = Date.now() + ensureTimeoutMs;
  while (Date.now() < deadline) {
    try {
      const server = await startWorkerScenarioServer(workerScenario.handle, {
        port,
        host: "127.0.0.1",
      });
      running = { server, port: server.port };
      return { port: server.port, started: true };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE") throw error;
      // Another process won the port: wait until its worker is probeable.
      if (await isWorkerScenarioServerAlive(port)) return { port, started: false };
      await sleep(100);
    }
  }
  throw new Error(
    `ensureWorkerScenarioServer: port ${port} is still busy without a probeable worker after ${ensureTimeoutMs}ms`,
  );
}

/** Closes THIS process's scenario server (another process's does not belong to us). */
export async function stopWorkerScenarioServer(): Promise<void> {
  if (!running) return;
  const { server } = running;
  running = undefined;
  await server.close();
}
