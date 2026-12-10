import path from "path";
import { mkdir } from "fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { config } from "config";
import { ensureMockGateway, MOCK_GATEWAY_PORT } from "../mocks/gateway/server";
import {
  ensureWorkerScenarioServer,
  WORKER_SCENARIO_PORT,
} from "../mocks/worker/server";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForPostgres(postgresUrl: string) {
  // docker compose up -d returns before healthcheck is "healthy"; poll until DB accepts connections.
  let lastError: unknown;
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const client = postgres(postgresUrl, { max: 1 });
    try {
      await client`select 1`;
      return;
    } catch (error) {
      lastError = error;
      await sleep(500);
    } finally {
      await client.end({ timeout: 0 }).catch(() => {});
    }
  }
  throw lastError;
}

async function globalSetup() {
  // The DSN comes from the static Test bundle (ADR 0011), not from the shell:
  // the Environment↔DB guardrail already validated `:5434/test` when loading
  // `env.test.ts`.
  const postgresUrl = config.postgresUrl();

  await waitForPostgres(postgresUrl);

  // D5 (coding-agent-bridge-consolidation): the projects listing reads the real
  // `codingAgentProjectsRoot` — the test-only `config.environment() === "test"`
  // branch in `getCodingAgentProjects` is gone — so the project directory the
  // journeys create sessions in must exist. Idempotent.
  await mkdir(path.join(config.codingAgentProjectsRoot(), "ai-chatbot"), {
    recursive: true,
  });

  // Mock Model Gateway (ADR 0010, ticket 02): .env.test points
  // MODEL_GATEWAY_URL to http://127.0.0.1:4001; make sure the mock is up before
  // the suite (idempotent: it reuses the port if another process already serves it).
  const gateway = await ensureMockGateway({ port: MOCK_GATEWAY_PORT });
  console.log(
    `[global-setup] Mock Model Gateway ${gateway.started ? "started" : "reused"} on :${gateway.port}`,
  );

  // Coding Agent Worker of the Test Environment (ADR 0016 §4): the frozen Test
  // bundle points `codingAgentWorkerUrl` at `http://localhost:3017`, so the
  // scenario server must be listening before the app answers its first BFF
  // request. Same lifecycle as the Mock Gateway above — in-process, idempotent,
  // torn down by the global teardown.
  const worker = await ensureWorkerScenarioServer({ port: WORKER_SCENARIO_PORT });
  console.log(
    `[global-setup] Worker scenario server ${worker.started ? "started" : "reused"} on :${worker.port}`,
  );

  const client = postgres(postgresUrl);
  const db = drizzle(client);

  try {
    console.log("Executing migrations...");
    await migrate(db, {
      migrationsFolder: path.join(
        __dirname,
        "../../lib/infrastructure/db/migrations",
      ),
    });
    console.log("Migrations completed");
  } catch (error) {
    console.error("Error en setup global:", error);
    throw error;
  } finally {
    await client.end();
  }
}

export default globalSetup;
