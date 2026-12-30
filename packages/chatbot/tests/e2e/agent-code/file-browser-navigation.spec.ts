import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { config } from "config";
import { test, expect } from "../fixtures";
import { JOURNEY_TIMEOUT_MS, openNewSession } from "./session";

const execFileAsync = promisify(execFile);

const COMMENT_TEXT = "Remember this line";
const INTRO_MARKDOWN = [
  "# Intro guide",
  "",
  "This guide explains the project layout.",
  "",
  "```ts",
  "export const answer = 42;",
  "```",
  "",
  "Final paragraph for navigation.",
  "",
].join("\n");
const OTHER_MARKDOWN = "# Other file\n\nOriginal line.\n";
const README_MARKDOWN = "# Fixture project\n\nRoot readme file.\n";

type FilesSearch = {
  scope: string | null;
  dir: string | null;
  file: string | null;
};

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

function pendingCommentCount(page: Page, name: string) {
  return listLink(page, name).getByLabel(
    "1 comment thread or pending comment",
  );
}

function breadcrumbs(page: Page) {
  // By role: right after a reload, React's hidden streaming copy of the
  // server-rendered header is still in the DOM.
  return page.getByRole("navigation", { name: "Current folder" });
}

function commentableMarkdown(page: Page) {
  return page.getByTestId("commentable-markdown");
}

function savedBlockMarker(page: Page) {
  return page.getByRole("button", {
    name: "Edit comment on block starting at line 1",
  });
}

async function expectPathname(page: Page, pathname: string): Promise<void> {
  await expect
    .poll(() => new URL(page.url()).pathname, {
      message: `URL pathname should be ${pathname}`,
    })
    .toBe(pathname);
}

async function expectSearch(
  page: Page,
  expected: FilesSearch,
): Promise<void> {
  await expect
    .poll(
      () => {
        const url = new URL(page.url());
        return {
          scope: url.searchParams.get("scope"),
          dir: url.searchParams.get("dir"),
          file: url.searchParams.get("file"),
        };
      },
      {
        message: `URL search params should be ${JSON.stringify(expected)}`,
      },
    )
    .toEqual(expected);
}

async function expectTreeRoot(page: Page, project: string, sessionId: string) {
  await expectPathname(page, filesPath(project, sessionId));
  await expectSearch(page, { scope: "tree", dir: null, file: null });
  await expect(listLink(page, "docs")).toBeVisible();
  await expect(listLink(page, "src")).toBeVisible();
  await expect(listLink(page, "README.md")).toBeVisible();
}

async function expectDocsFolder(
  page: Page,
  project: string,
  sessionId: string,
) {
  await expectPathname(page, filesPath(project, sessionId));
  await expectSearch(page, { scope: "tree", dir: "docs", file: null });
  await expect(listLink(page, "guide")).toBeVisible();
  await expect(breadcrumbs(page)).toContainText("docs");
}

async function expectGuideFolder(
  page: Page,
  project: string,
  sessionId: string,
) {
  await expectPathname(page, filesPath(project, sessionId));
  await expectSearch(page, { scope: "tree", dir: "docs/guide", file: null });
  await expect(listLink(page, "guide")).toHaveCount(0);
  await expect(listLink(page, "intro.md")).toBeVisible();
  await expect(breadcrumbs(page)).toContainText("guide");
}

async function expectIntroFile(
  page: Page,
  project: string,
  sessionId: string,
  options: { hasComment: boolean },
) {
  await expectPathname(page, filesPath(project, sessionId));
  await expectSearch(page, {
    scope: "tree",
    dir: null,
    file: "docs/guide/intro.md",
  });
  await expect(commentableMarkdown(page)).toContainText("Intro guide");
  await expect(breadcrumbs(page)).toContainText("intro.md");
  if (options.hasComment) {
    await expect(savedBlockMarker(page)).toBeVisible();
  }
}

async function expectUncommittedRoot(
  page: Page,
  project: string,
  sessionId: string,
) {
  await expectPathname(page, filesPath(project, sessionId));
  await expectSearch(page, { scope: "uncommitted", dir: null, file: null });
  const other = listLink(page, "other.md");
  await expect(other).toBeVisible();
  await expect(other).toContainText("modified");
  await expect(page.getByLabel("Close file")).toHaveCount(0);
}

async function expectOtherDiff(
  page: Page,
  project: string,
  sessionId: string,
) {
  await expectPathname(page, filesPath(project, sessionId));
  await expectSearch(page, {
    scope: "uncommitted",
    dir: null,
    file: "src/other.md",
  });
  await expect(page.getByLabel("Close file")).toBeVisible();
  await expect(fileBrowser(page)).toContainText("Modified uncommitted line.");
}

test.describe("Coding Agent — File Browser native navigation", () => {
  test.describe.configure({ timeout: JOURNEY_TIMEOUT_MS });
  // The browser is the only place that can verify the File Browser's URL is
  // the sole navigation source of truth: Links push real history entries,
  // browser Back/Forward replay them, a deep link reload reconstructs the same
  // view from SSR + search params, and a pending file comment survives those
  // navigations because PendingCommentsStore reads localStorage synchronously
  // on each route mount. Unit tests cover the pure location parser/builders and
  // the components in isolation, not the router/history/localStorage round trip.
  //
  // The fixture is an isolated real git repository inside the Test
  // Environment's projects root, created per worker and removed afterwards so
  // parallel journeys never share files or git state.

  let projectName = "";
  let projectPath = "";

  test.beforeEach(async ({}, testInfo) => {
    projectName = `fbt-nav-${testInfo.workerIndex}-${randomUUID().slice(0, 8)}`;
    projectPath = path.join(config.codingAgentProjectsRoot(), projectName);

    await fs.mkdir(path.join(projectPath, "docs", "guide"), {
      recursive: true,
    });
    await fs.mkdir(path.join(projectPath, "src"), { recursive: true });
    await fs.writeFile(
      path.join(projectPath, "README.md"),
      README_MARKDOWN,
    );
    await fs.writeFile(
      path.join(projectPath, "docs", "guide", "intro.md"),
      INTRO_MARKDOWN,
    );
    await fs.writeFile(
      path.join(projectPath, "src", "other.md"),
      OTHER_MARKDOWN,
    );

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
      "seed file browser fixture",
    ]);

    // A tracked modification so `scope=uncommitted` lists and diffs a file.
    await fs.appendFile(
      path.join(projectPath, "src", "other.md"),
      "Modified uncommitted line.\n",
    );
  });

  test.afterEach(async () => {
    if (projectPath) {
      await fs.rm(projectPath, { recursive: true, force: true });
    }
  });

  test("navigates folders, files and scopes with native history and keeps pending comments", async ({
    page,
  }) => {
    const sessionId = await openNewSession(page, projectName);
    const chatPath = `/agent/code/${projectName}/${sessionId}`;
    const filesUrl = filesPath(projectName, sessionId);

    // (a) Chat → File Browser.
    await page.getByLabel("Browse project files").click();
    await expectPathname(page, filesUrl);
    await expect(fileBrowser(page)).toBeVisible();
    // Bare `/files` defaults to the uncommitted scope and lists our change.
    await expect(listLink(page, "other.md")).toBeVisible();
    await expect(listLink(page, "other.md")).toContainText("modified");

    // (b) All files → docs → docs/guide → intro.md.
    await page.getByRole("tab", { name: "All files" }).click();
    await expectTreeRoot(page, projectName, sessionId);

    await listLink(page, "docs").click();
    await expectDocsFolder(page, projectName, sessionId);

    await listLink(page, "guide").click();
    await expectGuideFolder(page, projectName, sessionId);

    await listLink(page, "intro.md").click();
    await expectIntroFile(page, projectName, sessionId, { hasComment: false });

    // Add a pending comment on the heading block (line 1) of the Markdown
    // preview. The marker is always in the DOM; hover only reveals its icon.
    const headingBlock = page.locator('[data-comment-block="1"]');
    await expect(headingBlock).toBeVisible();
    await headingBlock.hover();
    await page
      .getByRole("button", {
        name: "Add comment on block starting at line 1",
      })
      .click();

    const dialog = page.getByRole("dialog", { name: "New comment" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Comment text").fill(COMMENT_TEXT);
    await dialog.getByRole("button", { name: "Add to message", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(headingBlock).toHaveAttribute("data-commented", "true");
    await expect(savedBlockMarker(page)).toBeVisible();

    // Breadcrumb navigation closes the file and lands in a non-root folder;
    // the file list shows the pending comment count.
    await breadcrumbs(page)
      .locator("a")
      .filter({ hasText: "guide" })
      .click();
    await expectGuideFolder(page, projectName, sessionId);
    await expect(pendingCommentCount(page, "intro.md")).toBeVisible();

    // Re-open the commented file from the non-root folder.
    await listLink(page, "intro.md").click();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    // (e) Reloading the canonical deep link reproduces the same view and the
    // persisted comment marker (localStorage rehydration, no lost drafts).
    await page.reload();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    // (c) Close the file, which lands in its folder, switch scope →
    // Uncommitted (scope root) and open the modified file's diff.
    await page.getByRole("link", { name: "Close file" }).click();
    await expectGuideFolder(page, projectName, sessionId);
    await page.getByRole("tab", { name: "Uncommitted" }).click();
    await expectUncommittedRoot(page, projectName, sessionId);

    await listLink(page, "other.md").click();
    await expectOtherDiff(page, projectName, sessionId);

    // (d) Browser Back walks the history in reverse, matching URL and view at
    // every step, including the commented file.
    await page.goBack();
    await expectUncommittedRoot(page, projectName, sessionId);

    await page.goBack();
    await expectGuideFolder(page, projectName, sessionId);

    await page.goBack();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    await page.goBack();
    await expectGuideFolder(page, projectName, sessionId);
    await expect(pendingCommentCount(page, "intro.md")).toBeVisible();

    await page.goBack();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    await page.goBack();
    await expectGuideFolder(page, projectName, sessionId);

    await page.goBack();
    await expectDocsFolder(page, projectName, sessionId);

    await page.goBack();
    await expectTreeRoot(page, projectName, sessionId);

    await page.goBack();
    await expectPathname(page, filesUrl);
    await expectSearch(page, { scope: null, dir: null, file: null });
    await expect(listLink(page, "other.md")).toBeVisible();

    // Forward replays the same steps and returns to the commented file.
    await page.goForward();
    await expectTreeRoot(page, projectName, sessionId);

    await page.goForward();
    await expectDocsFolder(page, projectName, sessionId);

    await page.goForward();
    await expectGuideFolder(page, projectName, sessionId);

    await page.goForward();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    // Legacy compatible deep link with an unescaped slash in `file`.
    await page.goto(`${filesUrl}?scope=tree&file=docs/guide/intro.md`);
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    // (e) Invalid `dir` alongside `file` is canonicalized with router.replace,
    // so Back returns to the previous location instead of a duplicate entry.
    await page.goto(`${filesUrl}?scope=uncommitted`);
    await expectUncommittedRoot(page, projectName, sessionId);

    await page.goto(
      `${filesUrl}?scope=tree&dir=../secret&file=docs/guide/intro.md`,
    );
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });
    await expect
      .poll(() => new URL(page.url()).searchParams.has("dir"))
      .toBe(false);

    await page.goBack();
    await expectUncommittedRoot(page, projectName, sessionId);

    await page.goForward();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });

    // (f) Back to chat via the header link: the pending comment appears in
    // PendingCommentsBar, and navigating back to /files remounts the provider
    // with the comment still intact.
    await page.getByRole("link", { name: "Close file" }).click();
    await expectGuideFolder(page, projectName, sessionId);
    await page.getByLabel("Back to chat").click();
    await expectPathname(page, chatPath);
    await expect(page.getByTestId("chat-container")).toBeVisible();

    const pendingBar = page.getByTestId("pending-comments-bar");
    await expect(pendingBar).toBeVisible();
    await expect(pendingBar).toContainText("intro.md:1");
    await expect(pendingBar).toContainText(COMMENT_TEXT);
    await expect(
      pendingBar.getByRole("button", {
        name: "Remove comment on docs/guide/intro.md line 1",
      }),
    ).toBeVisible();

    await page.getByLabel("Browse project files").click();
    await expectPathname(page, filesUrl);
    await expect(fileBrowser(page)).toBeVisible();
    await page.getByRole("tab", { name: "All files" }).click();
    await expectTreeRoot(page, projectName, sessionId);
    await listLink(page, "docs").click();
    await expectDocsFolder(page, projectName, sessionId);
    await listLink(page, "guide").click();
    await expectGuideFolder(page, projectName, sessionId);
    await expect(pendingCommentCount(page, "intro.md")).toBeVisible();
    await listLink(page, "intro.md").click();
    await expectIntroFile(page, projectName, sessionId, { hasComment: true });
  });
});
