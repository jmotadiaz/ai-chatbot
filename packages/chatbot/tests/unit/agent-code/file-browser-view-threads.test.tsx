/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { CommentThread } from "coding-agent/protocol";
import { FileBrowserView } from "@/components/code/file-browser/file-browser-view";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import { pendingCommentsStorageKey } from "@/lib/features/code/pending-comments/types";
import type { FileBrowserLocation } from "@/lib/features/code/file-browser/file-links";

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: navigation.replace,
    push: navigation.push,
    refresh: navigation.refresh,
  }),
  useSearchParams: () => navigation.searchParams,
}));

const fetchers = vi.hoisted(() => ({
  fetchChanges: vi.fn(),
  fetchDir: vi.fn(),
  fetchFile: vi.fn(),
}));

vi.mock(
  "@/lib/features/code/file-browser/file-browser-fetchers",
  () => fetchers,
);

vi.mock("@/lib/features/code/file-browser/highlight", () => ({
  DARK_THEME: "github-dark",
  LIGHT_THEME: "github-light",
  languageFromPath: () => "plaintext",
  tokenize: async (content: string) =>
    content
      .split("\n")
      .map((line) => (line ? [{ content: line, offset: 0 }] : [])),
}));

vi.mock("@/lib/features/code/actions", () => ({
  createCodingAgentSession: vi.fn(),
}));

vi.mock("@/lib/features/meta-prompt/hooks/use-prompt-refiner", () => ({
  usePromptRefiner: () => ({
    isLoadingRefinedPrompt: false,
    refinePrompt: vi.fn(),
    undo: vi.fn(),
    hasPreviousMessage: false,
  }),
}));

vi.stubGlobal("CSS", { supports: () => true });

function makeThread(input: {
  id: string;
  path?: string;
  startLine: number;
  endLine?: number;
  excerpt: string;
  resolved?: boolean;
}): CommentThread {
  return {
    id: input.id,
    anchor: {
      kind: "file",
      path: input.path ?? "a.ts",
      startLine: input.startLine,
      endLine: input.endLine ?? input.startLine,
      excerpt: input.excerpt,
    },
    resolved: input.resolved ?? false,
    messages: [
      {
        id: `${input.id}-m1`,
        author: "user",
        text: "Why?",
        userMessageId: "u1",
        timestamp: 1,
      },
    ],
  };
}

function renderView(
  search: string,
  options: {
    initialLocation: FileBrowserLocation;
    initialCommentThreads?: readonly CommentThread[];
  },
) {
  navigation.searchParams = new URLSearchParams(search);
  return render(
    <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
      <PendingCommentsProvider sessionId="s1">
        <FileBrowserView
          initialLocation={options.initialLocation}
          initialCommentThreads={options.initialCommentThreads}
        />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );
}

beforeEach(() => {
  navigation.replace.mockClear();
  navigation.push.mockClear();
  navigation.refresh.mockClear();
  fetchers.fetchChanges.mockReset();
  fetchers.fetchDir.mockReset();
  fetchers.fetchFile.mockReset();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.stubGlobal("CSS", { supports: () => true });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("FileBrowserView Comment Threads integration", () => {
  it("counts open threads plus new pending comments per file without double-counting replies", async () => {
    fetchers.fetchChanges.mockResolvedValue({ isGitRepo: true, files: [] });
    fetchers.fetchDir.mockResolvedValue([
      { name: "a.ts", path: "a.ts", kind: "file" },
      { name: "b.ts", path: "b.ts", kind: "file" },
    ]);
    window.localStorage.setItem(
      pendingCommentsStorageKey("s1"),
      JSON.stringify([
        {
          id: "new-1",
          file: "a.ts",
          startLine: 1,
          endLine: 1,
          lineText: "line one",
          text: "new comment",
          createdAt: 1,
        },
        {
          id: "reply-1",
          file: "a.ts",
          threadId: "t-open",
          startLine: 1,
          endLine: 1,
          lineText: "line one",
          text: "reply one",
          createdAt: 2,
        },
        {
          id: "reply-2",
          file: "a.ts",
          threadId: "t-other",
          startLine: 2,
          endLine: 2,
          lineText: "line two",
          text: "reply two",
          createdAt: 3,
        },
      ]),
    );

    const view = renderView("scope=tree", {
      initialLocation: { scope: "tree", dir: "", file: null },
      initialCommentThreads: [
        makeThread({ id: "t-open", path: "a.ts", startLine: 1, excerpt: "line one" }),
        makeThread({
          id: "t-resolved",
          path: "a.ts",
          startLine: 2,
          excerpt: "line two",
          resolved: true,
        }),
      ],
    });

    const linkA = await waitFor(() =>
      view.getByRole("link", { name: /a\.ts/ }),
    );
    expect(
      within(linkA).getByLabelText("2 comment threads or pending comments"),
    ).toBeTruthy();
    const linkB = view.getByRole("link", { name: /b\.ts/ });
    expect(within(linkB).queryByLabelText(/comment threads or pending comments/)).toBeNull();

    const bar = view.getByTestId("files-pending-bar");
    expect(bar.textContent).toContain("3 pending comments");
    const openChat = within(bar).getByRole("link", { name: "Open chat" });
    expect(openChat.getAttribute("href")).toBe("/agent/code/proj/s1");
  });

  it("hides the bottom bar when there are no pending comments or replies", async () => {
    fetchers.fetchChanges.mockResolvedValue({ isGitRepo: true, files: [] });
    fetchers.fetchDir.mockResolvedValue([
      { name: "a.ts", path: "a.ts", kind: "file" },
    ]);
    const view = renderView("scope=tree", {
      initialLocation: { scope: "tree", dir: "", file: null },
      initialCommentThreads: [
        makeThread({ id: "t-open", path: "a.ts", startLine: 1, excerpt: "line one" }),
      ],
    });
    await waitFor(() =>
      expect(view.getByRole("link", { name: /a\.ts/ })).toBeTruthy(),
    );
    expect(view.queryByTestId("files-pending-bar")).toBeNull();
  });

  it("handles resolve 409 with a visible alert and syncs 200 locally with router.refresh", async () => {
    fetchers.fetchChanges.mockResolvedValue({ isGitRepo: true, files: [] });
    fetchers.fetchDir.mockResolvedValue([]);
    fetchers.fetchFile.mockResolvedValue({
      kind: "file",
      content: "line one\nline two",
      language: "typescript",
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 409 });

    const view = renderView("scope=tree&file=a.ts", {
      initialLocation: { scope: "tree", dir: "", file: "a.ts" },
      initialCommentThreads: [
        makeThread({ id: "t1", path: "a.ts", startLine: 1, excerpt: "line one" }),
      ],
    });

    const marker = await waitFor(() =>
      view.getByRole("button", { name: "Open comment thread on line 1" }),
    );
    fireEvent.click(marker);

    // Reply from the floating panel adds a pending draft and shows the bar.
    const reply = view.getByPlaceholderText("Reply…");
    fireEvent.change(reply, { target: { value: "Please clarify" } });
    fireEvent.click(view.getByRole("button", { name: "Add to message" }));
    const bar = await waitFor(() => view.getByTestId("files-pending-bar"));
    expect(bar.textContent).toContain("1 pending comment");
    expect(
      within(bar).getByRole("link", { name: "Open chat" }).getAttribute("href"),
    ).toBe("/agent/code/proj/s1");

    fireEvent.click(view.getByRole("button", { name: "Resolve" }));
    const alert = await waitFor(() => view.getByRole("alert"));
    expect(alert.getAttribute("data-testid")).toBe(
      "comment-thread-resolve-error",
    );
    expect(alert.textContent).toContain(
      "Cannot resolve thread while the agent is running a turn.",
    );
    expect(navigation.refresh).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/agent/code/sessions/s1/comment-threads/t1/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ resolved: true }),
      }),
    );
    // 409 must not mutate local state.
    expect(
      view.getByRole("button", { name: "Resolve" }),
    ).toBeTruthy();
    expect(
      view
        .getByRole("button", { name: "Line 1" })
        .getAttribute("data-has-thread"),
    ).toBe("true");

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200 });
    fireEvent.click(view.getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(navigation.refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(view.queryByRole("alert")).toBeNull();
      expect(
        within(view.getByTestId("comment-thread-panel")).getByRole("button", {
          name: "Reopen",
        }),
      ).toBeTruthy();
    });
    expect(
      view
        .getByRole("button", { name: "Line 1" })
        .getAttribute("data-has-thread"),
    ).toBeNull();
    expect(view.getByTestId("file-threads-group-resolved")).toBeTruthy();
  });
});
