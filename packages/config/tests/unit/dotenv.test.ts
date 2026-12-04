import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBuildFlags, resetBuildFlagsForTests, setBuildFlags } from "../../src/facade";
import { composePostgresUrl } from "../../src/guardrails";
import { resetSecretsForTests, resolveDotenvSecrets } from "../../src/dotenv";

describe("composePostgresUrl", () => {
  it("composes standard coordinates and credentials into a valid Postgres DSN", () => {
    const url = composePostgresUrl({
      user: "myuser",
      password: "mypassword",
      host: "localhost",
      port: 5433,
      database: "dev",
    });
    expect(url).toBe("postgres://myuser:mypassword@localhost:5433/dev");
  });

  it("escapes special characters in username and password", () => {
    const url = composePostgresUrl({
      user: "user@domain.com",
      password: "p@ssword:with/special#chars",
      host: "127.0.0.1",
      port: 5434,
      database: "test",
    });
    expect(url).toBe(
      "postgres://user%40domain.com:p%40ssword%3Awith%2Fspecial%23chars@127.0.0.1:5434/test",
    );
  });
});

describe("resolveDotenvSecrets", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "config-dotenv-test-"));
  const mockEnvPath = path.join(tmpDir, ".env");

  fs.writeFileSync(
    mockEnvPath,
    [
      "POSTGRES_USER=mock_pg_user",
      "POSTGRES_PASSWORD=mock_pg_pass",
      "MODEL_GATEWAY_API_KEY=mock-gateway-key",
      "AUTH_SECRET=mock-auth-secret",
      "EXA_API_KEY=mock-exa-key",
      "CONTEXT7_API_KEY=mock-context7-key",
    ].join("\n") + "\n",
    "utf-8",
  );

  beforeEach(() => {
    resetSecretsForTests();
    resetBuildFlagsForTests();
  });

  afterEach(() => {
    resetSecretsForTests();
    resetBuildFlagsForTests();
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads required secrets from a .env file into memory without polluting process.env", () => {
    const secretKeys = [
      "POSTGRES_USER",
      "POSTGRES_PASSWORD",
      "MODEL_GATEWAY_API_KEY",
      "AUTH_SECRET",
      "EXA_API_KEY",
      "CONTEXT7_API_KEY",
    ] as const;
    const envBefore = Object.fromEntries(secretKeys.map((k) => [k, process.env[k]]));

    const secrets = resolveDotenvSecrets("dev", { envPath: mockEnvPath });
    expect(secrets.postgresUser).toBe("mock_pg_user");
    expect(secrets.postgresPassword).toBe("mock_pg_pass");
    expect(secrets.modelGatewayApiKey).toBe("mock-gateway-key");
    expect(secrets.authSecret).toBe("mock-auth-secret");
    expect(secrets.exaApiKey).toBe("mock-exa-key");
    expect(secrets.context7ApiKey).toBe("mock-context7-key");

    // Verify process.env was NEVER mutated (ADR 0014)
    const envAfter = Object.fromEntries(secretKeys.map((k) => [k, process.env[k]]));
    expect(envAfter).toEqual(envBefore);
  });

  it("returns verify placeholders when in verifyBuild mode and .env is missing", () => {
    setBuildFlags({ verifyBuild: true });
    expect(getBuildFlags().verifyBuild).toBe(true);

    const missingEnvPath = path.join(tmpDir, "missing.env");
    const secrets = resolveDotenvSecrets("prod", { envPath: missingEnvPath });
    expect(secrets.postgresUser).toBe("verify_user");
    expect(secrets.postgresPassword).toBe("verify_password");
    expect(secrets.authSecret).toBeDefined();
  });

  it("falls back to verify placeholders inside Vitest even when NODE_ENV=production is inherited", () => {
    const env = process.env as Record<string, string | undefined>;
    const prevNodeEnv = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      const missingEnvPath = path.join(tmpDir, "missing.env");
      const secrets = resolveDotenvSecrets("dev", { envPath: missingEnvPath });
      expect(secrets.postgresUser).toBe("verify_user");
      expect(secrets.postgresPassword).toBe("verify_password");
    } finally {
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
    }
  });
});
