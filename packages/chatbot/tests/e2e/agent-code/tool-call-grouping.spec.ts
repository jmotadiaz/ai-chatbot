import { test, expect } from "../fixtures";
import { JOURNEY_TIMEOUT_MS, openNewSession, sendPrompt } from "./session";

test.describe("Coding Agent — tool call grouping", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // The browser checks that the worker's streamed tool events become DOM
  // groups; a unit test covers grouping logic but not the stream-to-DOM path.
  // Unit equivalents stop short of it: group-items.test.ts pairs results by id
  // and drops orphans, tool-call-group.test.tsx renders one group, and
  // tool-summary.test.ts builds the header text. None of them runs the AG-UI
  // chunk relay into the mounted transcript, so only the browser shows one
  // visible group per streamed call with its real summary.
  //
  // The worker is the coding-agent scenario server started by the global setup
  // on :3017 (config.test.ts): the "list files" prompt answers two tool calls
  // (bash + view_file) with their step and result events.
  //
  // Tool rows live inside the ReAct Cycle that produced them, which starts
  // collapsed: the trigger names them, and this test opens it to reach them.
  test("renders one group per tool call with a non-empty summary", async ({ page }) => {
    await openNewSession(page);
    await sendPrompt(page, "list files and read README");

    const cycles = page.locator("[data-testid='react-cycle']");
    await expect(cycles.first()).toBeVisible({ timeout: 15000 });
    // The trigger names the work the cycle did, without expanding it.
    await expect(cycles.first()).toContainText(/tool/);

    // Wait for the turn to end (the running indicator is unmounted), so the
    // cycle list is final before it is expanded.
    await expect(page.getByTestId("agent-status")).toBeHidden({ timeout: 15000 });

    const triggers = cycles.locator("[data-slot='collapsible-trigger']");
    for (let i = 0; i < (await triggers.count()); i++) {
      const trigger = triggers.nth(i);
      if ((await trigger.getAttribute("aria-expanded")) === "false") {
        await trigger.click();
      }
    }

    const groups = page.locator("[data-testid='tool-call-group']");
    await expect(groups.first()).toBeVisible({ timeout: 15000 });
    const count = await groups.count();
    expect(count).toBeGreaterThanOrEqual(2);

    // Every group has a non-empty summary in its header.
    for (let i = 0; i < count; i++) {
      const text = await groups.nth(i).innerText();
      expect(text.length).toBeGreaterThan(0);
    }
  });
});
