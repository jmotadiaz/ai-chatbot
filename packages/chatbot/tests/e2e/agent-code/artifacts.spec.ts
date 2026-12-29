import fs from "node:fs/promises";
import path from "node:path";
import { config } from "config";
import { test, expect } from "../fixtures";
import { ARTIFACT_NAME } from "../../mocks/worker/server";
import { JOURNEY_TIMEOUT_MS, openNewSession, sendPrompt } from "./session";

const PROJECT = "ai-chatbot";
const ARTIFACT_DIR = path.join(config.codingAgentArtifactsDir(), PROJECT, ARTIFACT_NAME);
const ARTIFACT_FILE = path.join(ARTIFACT_DIR, "index.html");
const SEEDED_TEXT = "E2E artifact content";

test.describe("Coding Agent artifacts", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // This test needs a real browser because it verifies the end-to-end artifact
  // journey: a session is created through the sidebar, the worker scenario
  // server streams a Markdown link to a published artifact,
  // CodingAgentMarkdownAnchor intercepts it as a Next <Link>, the artifact
  // route renders the seeded index.html inside a sandboxed iframe, and "Back to
  // chat" returns to the session. Unit tests cover the anchor and the page in
  // isolation but cannot observe routing, iframe loading or auth cookies.
  //
  // The worker is the coding-agent scenario server started by the global setup
  // on :3017 (config.test.ts), never a real coding-agent process. The artifact
  // FILE is seeded by this spec: the scenario only answers with the view path a
  // `publish_artifact` call would return.

  test.beforeEach(async () => {
    await fs.mkdir(ARTIFACT_DIR, { recursive: true });
    await fs.writeFile(ARTIFACT_FILE, `<!DOCTYPE html><html><body><p>${SEEDED_TEXT}</p></body></html>`);
  });

  test.afterEach(async () => {
    await fs.rm(ARTIFACT_DIR, { recursive: true, force: true });
  });

  test("artifact link opens the sandboxed iframe view and Back to chat returns", async ({ page }) => {
    const sessionId = await openNewSession(page, PROJECT);
    await sendPrompt(page, "show me an artifact");

    const link = page.getByTestId("agent-artifact-link").first();
    await expect(link).toBeVisible({ timeout: 15000 });
    await link.click();

    // The artifact view is a cold-compiled route too (measured: 7.5 s on its
    // first hit in a run), so it gets the same budget as the session route.
    await page.waitForURL(new RegExp(`/agent/code/ai-chatbot/${sessionId}/artifacts/${ARTIFACT_NAME}`), { timeout: 30000 });

    // The sidebar opened for the new session stays docked across the navigation.
    await expect(page.getByTestId("sidebar-container")).toBeVisible();
    await expect(page.locator('[aria-label="Back to chat"]')).toBeVisible();

    // active sidebar row still points at this session
    await expect(page.locator(`[data-testid="agent-session-link"][href*="${sessionId}"]`)).toBeVisible();

    const iframe = page.locator("iframe");
    await expect(iframe).toBeVisible();
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-downloads allow-popups");
    await expect(iframe).not.toHaveAttribute("sandbox", /allow-same-origin/);

    const frame = page.frameLocator("iframe");
    await expect(frame.getByText(SEEDED_TEXT)).toBeVisible({ timeout: 15000 });

    await page.locator('[aria-label="Back to chat"]').click();
    await page.waitForURL(new RegExp(`/agent/code/ai-chatbot/${sessionId}$`), { timeout: 30000 });
    await expect(page.locator("[data-testid='chat-container']")).toBeVisible();
  });
});
