import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { config } from "config";
import { test, expect } from "../fixtures";
import {
  COMMENT_REPLY_PREFIX,
  COMMENT_SUMMARY_TEXT,
} from "../../mocks/worker/server";
import { JOURNEY_TIMEOUT_MS, openNewSession } from "./session";

const execFileAsync = promisify(execFile);

const COMMENT_LINE = 2;
const COMMENT_TEXT = "Why is the greeting hard-coded?";
const REPLY_TEXT = `${COMMENT_REPLY_PREFIX}${COMMENT_TEXT}`;
const SAMPLE_PATH = "src/greeting.ts";
const SAMPLE_SOURCE = [
  "export function greet(name: string) {",
  "  return `Hello, ${name}`;",
  "}",
  "",
].join("\n");

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

function filesPath(project: string, sessionId: string): string {
  return `/agent/code/${project}/${sessionId}/files`;
}

function fileBrowser(page: Page) {
  return page.getByTestId("file-browser-view");
}

function listLink(page: Page, name: string) {
  return fileBrowser(page).locator("ul a").filter({ hasText: name }).first();
}

async function expectPathname(page: Page, pathname: string): Promise<void> {
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: `URL pathname should be ${pathname}`,
    })
    .toBe(pathname);
}

async function expectOpenFile(page: Page, file: string): Promise<void> {
  await expect
    .poll(() => new URL(page.url()).searchParams.get("file"), {
      message: `Open file should be ${file}`,
    })
    .toBe(file);
}

test.describe("Coding Agent — Comment Threads journey", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // Browser-only guarantee: the full Comment Threads journey crosses the real
  // File Browser, the composer, the SSE relay and the session store. A real
  // reload proves the thread and its agent reply hydrate from the Worker's
  // SessionSnapshot, and Resolve/Reopen prove the resolution round-trips
  // through the Bridge to the Worker and persists across reloads. Unit suites
  // cover each seam in isolation but cannot observe the Next route, the
  // localStorage pending drafts or the browser history together.
  //
  // The fixture is an isolated real git repository inside the Test
  // Environment's projects root, created per worker and removed afterwards so
  // parallel journeys never share files or git state. The Worker is the
  // scenario server on :3017 (global setup).
  let projectName = "";
  let projectPath = "";

  test.beforeEach(async ({}, testInfo) => {
    projectName = `ct-${testInfo.workerIndex}-${randomUUID().slice(0, 8)}`;
    projectPath = path.join(config.codingAgentProjectsRoot(), projectName);

    await fs.mkdir(path.join(projectPath, "src"), { recursive: true });
    await fs.writeFile(path.join(projectPath, SAMPLE_PATH), SAMPLE_SOURCE);

    await git(projectPath, ["init", "-q"]);
    await git(projectPath, ["add", "-A"]);
    await git(projectPath, [
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=Test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "seed comment threads fixture",
    ]);
  });

  test.afterEach(async () => {
    if (projectPath) {
      await fs.rm(projectPath, { recursive: true, force: true });
    }
  });

  test("comments a file line, receives a live reply, persists across reloads and resolves/reopens", async ({
    page,
  }) => {
    const sessionId = await openNewSession(page, projectName);
    const chatPath = `/agent/code/${projectName}/${sessionId}`;
    const filesUrl = filesPath(projectName, sessionId);

    // 1. Open the sample file in the File Browser.
    await page.getByLabel("Browse project files").click();
    await expectPathname(page, filesUrl);
    await expect(fileBrowser(page)).toBeVisible();
    await page.getByRole("tab", { name: "All files" }).click();
    await listLink(page, "src").click();
    await listLink(page, "greeting.ts").click();
    await expectPathname(page, filesUrl);
    await expectOpenFile(page, SAMPLE_PATH);
    await expect(fileBrowser(page)).toContainText("export function greet");

    // 2. Comment on a source line with "Add to message".
    const addMarker = page.getByRole("button", {
      name: `Add comment on line ${COMMENT_LINE}`,
    });
    await expect(addMarker).toBeVisible();
    await addMarker.click();

    const composer = page.getByRole("dialog", { name: "New comment" });
    await expect(composer).toBeVisible();
    await composer.getByLabel("Comment text").fill(COMMENT_TEXT);
    await composer
      .getByRole("button", { name: "Add to message", exact: true })
      .click();
    await expect(composer).toBeHidden();
    await expect(
      page.getByRole("button", {
        name: `Edit comment on line ${COMMENT_LINE}`,
      }),
    ).toBeVisible();

    // 3. Bottom bar shows the pending count and navigates to the chat.
    const pendingBar = page.getByTestId("files-pending-bar");
    await expect(pendingBar).toBeVisible();
    await expect(pendingBar).toContainText("1 pending comment");
    await pendingBar.getByRole("link", { name: "Open chat" }).click();
    await expectPathname(page, chatPath);
    await expect(page.getByTestId("chat-container")).toBeVisible();
    await expect(page.getByTestId("pending-comments-bar")).toContainText(
      COMMENT_TEXT,
    );

    // 4. Send from the chat composer without prompt text (comment-only send).
    const sendButton = page.locator(
      "button[aria-label='Send message'][type='submit']",
    );
    await expect(sendButton).toBeVisible({ timeout: 15000 });
    await expect(sendButton).not.toBeDisabled();
    await sendButton.click();

    // 5. The compact header and card appear live: "Replying…" first, then the
    // agent reply from the reply_to_comment tool result, then the summary.
    await expect(
      page.getByTestId("user-comment-compact-header"),
    ).toBeVisible({ timeout: 15000 });
    const cards = page.getByTestId("comment-thread-cards");
    await expect(cards).toBeVisible({ timeout: 15000 });
    const card = cards.getByTestId("comment-thread-card");
    const cardToggle = card.locator("button[aria-expanded]");
    await expect(card).toHaveCount(1);
    // Cards are collapsed by default and expose status badges in summary.
    await expect(cardToggle).toHaveAttribute("aria-expanded", "false");
    await expect(card.getByTestId("thread-status")).toHaveText("Replying…");
    await cardToggle.click();
    await expect(card).toContainText(COMMENT_TEXT);
    await expect(card.getByTestId("comment-thread-reply")).toContainText(
      REPLY_TEXT,
      { timeout: 15000 },
    );
    await expect(page.getByText(COMMENT_SUMMARY_TEXT)).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByTestId("agent-status")).toBeHidden({
      timeout: 15000,
    });
    await expect(card.getByTestId("thread-status")).toHaveCount(0);

    // 6. A real reload hydrates the thread and its reply from SessionSnapshot;
    // cards are still collapsed by default until clicked.
    await page.reload();
    await expect(page.getByTestId("chat-container")).toBeVisible();
    const reloadedCards = page.getByTestId("comment-thread-cards");
    await expect(reloadedCards).toBeVisible({ timeout: 15000 });
    const reloadedCard = reloadedCards.getByTestId("comment-thread-card");
    const reloadedToggle = reloadedCard.locator("button[aria-expanded]");
    await expect(reloadedCard).toHaveCount(1);
    await expect(reloadedToggle).toHaveAttribute("aria-expanded", "false");
    await reloadedToggle.click();
    await expect(reloadedCard).toContainText(COMMENT_TEXT);
    await expect(
      reloadedCard.getByTestId("comment-thread-reply"),
    ).toContainText(REPLY_TEXT);
    await expect(page.getByText(COMMENT_SUMMARY_TEXT)).toBeVisible();

    // 7. Resolve persists across a reload (badge visible collapsed); Reopen
    // reopens the thread once expanded.
    await reloadedCard.getByRole("button", { name: "Resolve" }).click();
    await expect(reloadedCard.getByTestId("thread-status")).toHaveText(
      "Resolved",
    );
    await expect(
      reloadedCard.getByRole("button", { name: "Reopen" }),
    ).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("chat-container")).toBeVisible();
    const persistedCards = page.getByTestId("comment-thread-cards");
    await expect(persistedCards).toBeVisible({ timeout: 15000 });
    const persistedCard = persistedCards.getByTestId("comment-thread-card");
    await expect(persistedCard).toHaveCount(1);
    await expect(
      persistedCard.locator("button[aria-expanded]"),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(persistedCard.getByTestId("thread-status")).toHaveText(
      "Resolved",
    );
    await persistedCard.locator("button[aria-expanded]").click();
    await expect(
      persistedCard.getByRole("button", { name: "Reopen" }),
    ).toBeVisible();

    await persistedCard.getByRole("button", { name: "Reopen" }).click();
    await expect(
      persistedCard.getByRole("button", { name: "Resolve" }),
    ).toBeVisible();
    await expect(persistedCard.getByTestId("thread-status")).toHaveCount(0);

    // 8. The reopened thread is still anchored and open in the File Browser.
    await persistedCard.getByRole("link", { name: "Open file" }).click();
    await expectPathname(page, filesUrl);
    await expectOpenFile(page, SAMPLE_PATH);
    await expect(fileBrowser(page)).toBeVisible();
    const threadMarker = page.getByRole("button", {
      name: `Open comment thread on line ${COMMENT_LINE}`,
    });
    await expect(threadMarker).toBeVisible({ timeout: 15000 });
    await threadMarker.click();

    const panel = page.getByRole("dialog", {
      name: `Comment thread on line ${COMMENT_LINE}`,
    });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(COMMENT_TEXT);
    await expect(panel).toContainText(REPLY_TEXT);
    await expect(panel.getByRole("button", { name: "Resolve" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Reopen" })).toHaveCount(0);
  });
});
