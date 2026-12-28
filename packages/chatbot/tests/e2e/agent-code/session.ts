import { expect, type Page } from "@playwright/test";

/**
 * Shared steps of the Coding Agent journeys against the Test Environment's
 * worker scenario server (`:3017`, started by the Playwright global setup).
 *
 * These are page-level affordances only: the sidebar that creates the session,
 * the composer that submits a prompt. What the worker answers is the
 * consumer-owned profile in `tests/mocks/worker/profile.ts`.
 */

/**
 * Every journey in this directory visits routes Turbopack compiles on first
 * hit (`/agent/code/[project]/[sessionId]`, the artifact view, the BFF API).
 * On a cold tree, parallel workers queue behind those compiles, and a single
 * journey has been measured at over 40 s before its first assertion. The
 * budget stays generous on purpose: it is a hang detector, not a performance
 * assertion.
 */
export const JOURNEY_TIMEOUT_MS = 120_000;

/** Opens a brand-new session of `project` from the sidebar and returns its id. */
export async function openNewSession(
  page: Page,
  project = "ai-chatbot",
): Promise<string> {
  await page.goto("/");

  await page.locator("[aria-label='Toggle sidebar']").first().click();
  await expect(page.getByTestId("sidebar-container")).toHaveClass(/w-80/);

  const projectItem = page
    .getByTestId("agent-project-item")
    .filter({ hasText: project });
  await projectItem.click();
  await projectItem.getByTestId("agent-new-session").click();

  // First hit of `/agent/code/[project]/[sessionId]` compiles on demand: with
  // several journeys opening their first session at once, the cold compile of
  // that route alone has been measured at 8 s, so this waits for the route, not
  // for a fixed budget.
  await page.waitForURL(
    (url) =>
      decodeURIComponent(url.pathname).startsWith(`/agent/code/${project}/`),
    { timeout: 30000 },
  );
  await expect(page.locator("[data-testid='chat-container']")).toBeVisible();

  const sessionId = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(sessionId).toBeTruthy();
  return sessionId;
}

/**
 * Types `text` into the composer and submits it. While the session snapshot
 * loads, the send control renders as a spinner (type="button", not disabled)
 * whose click is a no-op, so the submit button is waited for explicitly.
 */
export async function sendPrompt(page: Page, text: string): Promise<void> {
  const chatInput = page.locator("[data-testid='chat-input']");
  await chatInput.click();
  await chatInput.fill(text);

  const sendButton = page.locator("button[aria-label='Send message'][type='submit']");
  await expect(sendButton).toBeVisible({ timeout: 15000 });
  await expect(sendButton).not.toBeDisabled();
  await sendButton.click();
}
