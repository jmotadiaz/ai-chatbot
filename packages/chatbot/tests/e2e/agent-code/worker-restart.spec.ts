import { test, expect } from "../fixtures";
import {
  LONG_TASK_MARKER,
  LONG_TASK_TEXT,
  RESTART_RECOVERY_TEXT,
} from "../../mocks/worker/server";
import { JOURNEY_TIMEOUT_MS, openNewSession, sendPrompt } from "./session";

test.describe("Coding Agent — worker restart during a reconnect", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // ADR 0007/ADR 0016 guarantee made visible: a reconnect whose cursor belongs
  // to a log epoch the restarted worker no longer has is answered with a real
  // 409 BEFORE any stream exists. The client therefore resets its cursor and
  // re-reads the snapshot instead of ending the SSE stream with a RUN_ERROR, so
  // after a reload the user sees the session resynchronised — the interrupted
  // turn's transcript included — and no error banner.
  //
  // Only a browser can verify this: the trigger is a real page reload (server
  // render + client reconnect), and the outcome is the mounted transcript.
  // tests/unit/agent-code/connect-route.test.ts asserts the 409 mapping and
  // use-coding-agent's suites assert the recovery hook, but neither runs a
  // reload against a worker whose epoch actually changed.
  //
  // The scenario simulates the restart inside the reconnect: the "long task"
  // prompt leaves the worker owning a turn (so the reload has a run to resume)
  // and the first `connectToSession` answers the stale cursor with `409` after
  // bumping the log's epoch and closing the interrupted turn.
  test("a stale cursor after a reload resets the cursor and resynchronises the transcript", async ({ page }) => {
    const sessionId = await openNewSession(page);
    await sendPrompt(page, `run the ${LONG_TASK_MARKER}`);
    await expect(page.getByText(LONG_TASK_TEXT)).toBeVisible({ timeout: 15000 });

    // The worker still owns the turn, so the reload reconnects from the cursor
    // the run stream left behind — an epoch the restarted worker lost.
    await page.reload();
    await expect(page.locator("[data-testid='chat-container']")).toBeVisible();

    // The resynchronised transcript: the answer the restarted worker wrote for
    // the interrupted turn exists only in the post-restart snapshot, so its
    // presence proves the cursor reset ran (a failed reconnect would leave the
    // pre-restart messages behind and show a RUN_ERROR instead).
    await expect(page.getByText(RESTART_RECOVERY_TEXT)).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(LONG_TASK_TEXT)).toBeVisible();
    await expect(page.locator("[data-testid='chat-container'] [role='alert']")).toHaveCount(0);

    // The restarted worker reports the turn as finished.
    const snapshot = await page.request.get(`/api/agent/code/sessions/${sessionId}/snapshot`);
    expect(snapshot.ok()).toBeTruthy();
    expect(((await snapshot.json()) as { running: boolean }).running).toBe(false);
  });
});
