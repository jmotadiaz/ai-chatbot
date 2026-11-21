import { ensureWorkerScenarioServer, WORKER_SCENARIO_PORT } from "./server";

/**
 * CLI entry of the Coding Agent Worker of the Test Environment:
 * `pnpm --filter chatbot exec tsx tests/mocks/worker/main.ts`
 * (or `tsx ... -- --port 3017`). For the tests and the e2e global setup, use
 * `ensureWorkerScenarioServer()`/`stopWorkerScenarioServer()` directly.
 */
const portArg = process.argv.indexOf("--port");
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : WORKER_SCENARIO_PORT;

void ensureWorkerScenarioServer({ port }).then((handle) => {
  console.log(`[worker-scenario] listening on http://127.0.0.1:${handle.port}`);
});
