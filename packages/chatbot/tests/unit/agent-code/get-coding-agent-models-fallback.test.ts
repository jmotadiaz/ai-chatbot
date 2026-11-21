import { describe, it, expect, vi } from "vitest";
import { http, HttpResponse } from "msw";

vi.mock("@/lib/features/auth/auth-config", () => ({
  auth: async () => ({ user: { id: "user-1" } }),
}));

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  FileTraceSink: class {
    async open() {}
    async close() {}
  },
  runWithTraceContext: <T>(_ctx: unknown, fn: () => Promise<T>) => fn(),
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

import { setupWorkerHarness } from "../../helpers/worker-harness";
import { getCodingAgentModels } from "@/lib/features/code/actions";

/**
 * A transport failure is not a scenario the protocol can render — the worker is
 * down, so no HTTP answer exists. The harness's escape hatch expresses that
 * directly (`HttpResponse.error()`), which is exactly the seam MSW is here for.
 */
const worker = setupWorkerHarness();

describe("getCodingAgentModels error handling", () => {
  it("degrades gracefully to empty array when the worker is unreachable", async () => {
    worker.server.use(http.post("*/rpc", () => HttpResponse.error()));

    const models = await getCodingAgentModels();

    expect(models).toEqual([]);
  });
});
