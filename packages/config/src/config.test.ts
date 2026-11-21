import { repoPath, packagePath } from "./paths";
import type { StructuralConfig } from "./types";

/**
 * TEST structural configuration (versioned, no secrets).
 *
 * Pi runtime isolated under `.pi-test/*` (ADR 0002 v2), Model Gateway mock on
 * `:4001` (ADR 0010) and the Coding Agent Worker's scenario server on `:3017`
 * (ADR 0016 §4). The Playwright webServer serves the chatbot on `:3001`; the
 * Vitest tests do not open a port.
 */
export const configTest = {
  environment: "test",
  port: 3001,
  modelGatewayUrl: "http://127.0.0.1:4001",
  postgresHost: "127.0.0.1",
  postgresPort: 5434,
  postgresDatabase: "test",
  codingAgentEnabled: true,
  codingAgentProjectsRoot: repoPath("coding-agent-projects"),
  codingAgentSessionsDir: packagePath("coding-agent", ".pi-test/sessions"),
  // In test the chatbot does NOT talk to the real worker: it talks to the
  // coding-agent scenario server started by the E2E global setup. A real
  // listening origin, not a route inside this app: the BFF must reach the
  // worker the same way it does in Development and Production.
  codingAgentWorkerUrl: "http://localhost:3017",
  codingAgentWorkerPort: 3015,
  codingAgentAuthJson: packagePath("coding-agent", ".pi-test/auth.json"),
  codingAgentModelsJson: packagePath("coding-agent", ".pi-test/models.json"),
  codingAgentAgentDir: packagePath("coding-agent", ".pi-test/agent"),
  codingAgentPiPackagesDir: packagePath("coding-agent", ".pi-test/packages"),
  codingAgentArtifactsDir: packagePath("coding-agent", ".pi-test/artifacts"),
  contextWindow: 128000,
  debugChunking: false,
  disableDevIndicator: true,
  otelEnabled: false,
  authTrustHost: false,
  serverOutput: false,
  privateBehavior: "enabled",
  traceEnabled: false,
  traceRaw: false,
  traceDir: packagePath("coding-agent", ".pi-test/traces"),
  nextBuildDir: ".next",
} satisfies StructuralConfig;
