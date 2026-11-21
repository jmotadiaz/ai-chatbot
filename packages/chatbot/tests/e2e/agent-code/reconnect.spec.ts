import { test, expect } from "../fixtures";
import { JOURNEY_TIMEOUT_MS, openNewSession } from "./session";

test.describe("Coding Agent reconnect", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // Reloading a session route and issuing a cookie-backed status request
  // require a browser: this keeps the page-lifecycle guarantee that a reload
  // lands on the same session and the authenticated status endpoint still
  // answers for it. A unit test cannot observe a real reload, the Next.js page
  // render or the browser's cookie jar.
  //
  // This journey deliberately reloads a session that is NOT running: the
  // mid-run reconnection guarantees are
  // tests/unit/agent-code/mid-run-reconnect-route.test.ts (status while the run
  // is active, resume after a dropped attachment with no replayed events),
  // tests/unit/agent-code/use-coding-agent.lifecycle.test.tsx (visibilitychange,
  // pagehide/pageshow, freeze, focus, online) and, end to end, the epoch-mismatch
  // restart journey in worker-restart.spec.ts.
  //
  // The worker is the coding-agent scenario server started by the global setup
  // on :3017 (config.test.ts), never a real coding-agent process.
  test("status endpoint returns running: false for a fresh session after a reload", async ({ page }) => {
    const sessionId = await openNewSession(page);

    await page.reload();
    await expect(page.locator("[data-testid='chat-container']")).toBeVisible();

    const status = await page.request.get(
      `/api/agent/code/sessions/${sessionId}/status`,
    );
    expect(status.ok()).toBeTruthy();
    const body = (await status.json()) as { running: boolean };
    expect(body.running).toBe(false);
  });
});
