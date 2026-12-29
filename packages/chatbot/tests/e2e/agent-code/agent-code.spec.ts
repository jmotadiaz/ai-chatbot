import { test, expect } from "../fixtures";
import { HELLO_TEXT } from "../../mocks/worker/server";
import { JOURNEY_TIMEOUT_MS, openNewSession, sendPrompt } from "./session";

test.describe("Coding Agent", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // This test needs a real browser because it verifies the sidebar-to-session
  // journey: the project tree in the sidebar creates a session, Next.js routes to
  // /agent/code/<project>/<sessionId>, and the composer submits through the real
  // client assembly to the worker. A unit test would omit the routing and
  // the browser-side wiring between the sidebar, the router, and the composer.
  //
  // Unit equivalents run in jsdom against the same UI: AgentCodeSection covers
  // the project tree, session creation and navigation intent, and the
  // useCodingAgent suites cover the send opening a run. They cannot observe the
  // Next.js route, the session page render or the real navigation.
  //
  // The worker is the coding-agent scenario server started by the global setup
  // on :3017 (config.test.ts), never a real coding-agent process.
  test("user can open a session from the sidebar and send a message", async ({ page }) => {
    await openNewSession(page);
    await sendPrompt(page, "Hello agent");

    await expect(page.getByText(HELLO_TEXT)).toBeVisible();
    // The docked sidebar stays mounted, so the session has to show up in it
    // once the first prompt names it, without a navigation.
    await expect(
      page.getByTestId("sidebar-container").getByText("Hello agent"),
    ).toBeVisible();
  });
});
