import { test, expect } from "../fixtures";
import {
  LONG_TASK_MARKER,
  LONG_TASK_TEXT,
  MESSAGE_EDIT_REJECTED,
} from "../../mocks/worker/server";
import { JOURNEY_TIMEOUT_MS, openNewSession, sendPrompt } from "./session";

test.describe("Coding Agent — a rejected Message Edit", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // ADR 0015/ADR 0016 guarantee made visible: the worker refuses to rewind a
  // session it is still running, and it refuses BEFORE the stream exists, so
  // the refusal reaches the composer as a real HTTP 409 with the worker's own
  // message. This needs a browser: the banner lives above the composer, the
  // draft has to survive in the textarea, and the edit banner has to stay
  // mounted — none of it is observable from a route test, which asserts the
  // status and the body (tests/unit/agent-code/message-edit-route.test.ts) but
  // never the mounted React tree.
  //
  // The divergence the journey needs (the client idle, the worker busy) is the
  // one that makes the refusal reachable at all: the "long task" prompt ends
  // its run stream while the worker keeps the turn. It is fixture data, not a
  // protocol quirk — the worker's answer is the real `409`.
  test("keeps the edited text in the composer and shows the worker's refusal", async ({ page }) => {
    await openNewSession(page);
    await sendPrompt(page, `run the ${LONG_TASK_MARKER}`);

    // The visible Turn is over: its text is in the transcript and the composer
    // is idle, which is what shows the Message Edit pencil.
    await expect(page.getByText(LONG_TASK_TEXT)).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("agent-status")).toBeHidden({ timeout: 15000 });

    const pencil = page.getByTestId("edit-user-message").first();
    await expect(pencil).toBeVisible({ timeout: 15000 });
    await pencil.click();

    const chatInput = page.locator("[data-testid='chat-input']");
    await expect(page.getByTestId("edit-message-banner")).toBeVisible();
    await expect(chatInput).toHaveValue(`run the ${LONG_TASK_MARKER}`);

    const sendButton = page.locator("button[aria-label='Send message'][type='submit']");
    await expect(sendButton).toBeVisible({ timeout: 15000 });
    await sendButton.click();

    // The worker's message, verbatim, in the composer's banner.
    const banner = page.locator("[data-testid='chat-container'] [role='alert']");
    await expect(banner).toContainText(MESSAGE_EDIT_REJECTED, { timeout: 15000 });
    // Nothing was lost: the edit is still armed and the text is still the draft.
    await expect(chatInput).toHaveValue(`run the ${LONG_TASK_MARKER}`);
    await expect(page.getByTestId("edit-message-banner")).toBeVisible();
  });
});
