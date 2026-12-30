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
import {
  CodeViewFrame,
  type DisplayLine,
  type LoadState,
} from "@/components/code/file-browser/code-view-frame";
import {
  PendingCommentsProvider,
  usePendingComments,
} from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import { fileViewHref } from "@/lib/features/code/file-browser/file-links";
import { pendingCommentsStorageKey } from "@/lib/features/code/pending-comments/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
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

const CommentsProbe: React.FC = () => {
  const { comments } = usePendingComments();
  return <output data-testid="comments">{JSON.stringify(comments)}</output>;
};

function readyLoad(
  sourceContent: string,
  path = "src/a.ts",
): LoadState {
  const lines = sourceContent.split("\n");
  const isMarkdown = /\.(?:md|markdown)$/i.test(path);
  return {
    status: "ready",
    sourceContent,
    lines: lines.map(
      (content, index): DisplayLine => ({
        id: `${index + 1}`,
        content,
        tokens: [{ content, offset: 0 }] as unknown as DisplayLine["tokens"],
        oldLineNumber: null,
        newLineNumber: index + 1,
        changeKind: isMarkdown ? "unchanged" : "unchanged",
        navigationIndex: null,
      }),
    ),
  };
}

function partialLoad(
  sourceContent: string,
  visibleLineNumbers: number[],
): LoadState {
  const lines = sourceContent.split("\n");
  return {
    status: "ready",
    sourceContent,
    lines: visibleLineNumbers.map((lineNumber) => ({
      id: `${lineNumber}`,
      content: lines[lineNumber - 1] ?? "",
      tokens: [],
      oldLineNumber: null,
      newLineNumber: lineNumber,
      changeKind: "unchanged",
      navigationIndex: null,
    })),
  };
}

function makeThread(input: {
  id?: string;
  path?: string;
  startLine: number;
  endLine?: number;
  excerpt: string;
  resolved?: boolean;
  messages?: CommentThread["messages"];
}): CommentThread {
  return {
    id: input.id ?? "t1",
    anchor: {
      kind: "file",
      path: input.path ?? "src/a.ts",
      startLine: input.startLine,
      endLine: input.endLine ?? input.startLine,
      excerpt: input.excerpt,
    },
    resolved: input.resolved ?? false,
    messages: input.messages ?? [
      {
        id: "m1",
        author: "user",
        text: "Why is this here?",
        userMessageId: "u1",
        timestamp: 1,
      },
    ],
  };
}

interface RenderFrameOptions {
  path?: string;
  load: LoadState;
  threads?: readonly CommentThread[];
  isRunning?: boolean;
  activeTurnThreadIds?: readonly string[];
  focusLine?: number | null;
  onResolveThread?: (threadId: string, resolved: boolean) => void;
  resolveError?: string | null;
  onDismissResolveError?: () => void;
}

function renderFrame(options: RenderFrameOptions) {
  const path = options.path ?? "src/a.ts";
  return render(
    <CodingAgentSessionIdsProvider project="p" sessionId="s">
      <PendingCommentsProvider sessionId="s">
        <CodeViewFrame
          path={path}
          load={options.load}
          navigationCount={0}
          selectorForIndex={() => null}
          project="p"
          sessionId="s"
          commentThreads={options.threads}
          isRunning={options.isRunning}
          activeTurnThreadIds={options.activeTurnThreadIds}
          focusLine={options.focusLine}
          onResolveThread={options.onResolveThread}
          resolveError={options.resolveError}
          onDismissResolveError={options.onDismissResolveError}
        />
        <CommentsProbe />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );
}

function storedComments(view: ReturnType<typeof renderFrame>) {
  return JSON.parse(view.getByTestId("comments").textContent ?? "[]") as Array<
    Record<string, unknown>
  >;
}

const CONTENT = [
  "const a = 1;",
  "const b = 2;",
  "const c = 3;",
  "const d = 4;",
].join("\n");

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1024,
  });
});

describe("CodeViewFrame Comment Threads", () => {
  it("marks open thread lines and opens the floating panel instead of a new composer", async () => {
    const thread = makeThread({
      startLine: 2,
      endLine: 3,
      excerpt: "const b = 2;\nconst c = 3;",
    });
    const view = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
    });

    const line2 = view.getByRole("button", { name: "Line 2" });
    const line3 = view.getByRole("button", { name: "Line 3" });
    expect(line2.getAttribute("data-has-thread")).toBe("true");
    expect(line3.getAttribute("data-has-thread")).toBe("true");

    const marker = view.getByRole("button", {
      name: "Open comment thread on line 2",
    });
    fireEvent.click(marker);

    const dialog = view.getByRole("dialog", {
      name: "Comment thread on lines 2–3",
    });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(dialog.getAttribute("data-testid")).toBe("comment-thread-panel");
    expect(dialog.getAttribute("data-thread-id")).toBe("t1");
    expect(dialog.getAttribute("data-comment-panel")).toBe("true");
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    expect(view.getByText("Why is this here?")).toBeTruthy();

    // Clicking another covered line keeps the same thread open (uniqueness).
    fireEvent.click(line3);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    expect(
      view.getByRole("dialog", { name: "Comment thread on lines 2–3" }),
    ).toBeTruthy();
  });

  it("closes the panel on Escape and returns focus to the anchor line marker", () => {
    const thread = makeThread({
      startLine: 2,
      endLine: 2,
      excerpt: "const b = 2;",
    });
    const view = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
    });
    const marker = view.getByRole("button", {
      name: "Open comment thread on line 2",
    });
    fireEvent.click(marker);
    expect(
      view.getByRole("dialog", { name: "Comment thread on line 2" }),
    ).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.queryByTestId("comment-thread-panel")).toBeNull();
    expect(document.activeElement).toBe(marker);
  });

  it("opens a floating popover above 820px and a bottom sheet at <= 820px", () => {
    const thread = makeThread({
      startLine: 2,
      endLine: 2,
      excerpt: "const b = 2;",
    });

    const desktop = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
    });
    fireEvent.click(
      desktop.getByRole("button", { name: "Open comment thread on line 2" }),
    );
    const desktopDialog = desktop.getByRole("dialog");
    expect(desktopDialog.getAttribute("data-layout")).toBe("popover");
    cleanup();

    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 800,
    });
    const mobile = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
    });
    fireEvent.click(
      mobile.getByRole("button", { name: "Open comment thread on line 2" }),
    );
    const mobileDialog = mobile.getByRole("dialog");
    expect(mobileDialog.getAttribute("data-layout")).toBe("sheet");
    expect(mobileDialog.className).toContain("max-[820px]:inset-x-0");
    expect(mobileDialog.className).toContain("max-[820px]:bottom-0");
    expect(mobileDialog.className).toContain("max-[820px]:w-full");
  });

  it("adds a reply to PendingCommentsStore with the threadId and clears the input", async () => {
    const thread = makeThread({
      startLine: 2,
      endLine: 2,
      excerpt: "const b = 2;",
    });
    const view = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
    });
    fireEvent.click(
      view.getByRole("button", { name: "Open comment thread on line 2" }),
    );

    const textarea = view.getByPlaceholderText("Reply…");
    fireEvent.change(textarea, { target: { value: "  tighten this  " } });
    fireEvent.click(view.getByRole("button", { name: "Add to message" }));

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "file",
          file: "src/a.ts",
          threadId: "t1",
          startLine: 2,
          endLine: 2,
          lineText: "const b = 2;",
          text: "tighten this",
        }),
      ]);
    });
    expect((textarea as HTMLTextAreaElement).value).toBe("");
  });

  it("shows Replying… during an active turn and No reply once it finishes", () => {
    const thread = makeThread({
      startLine: 2,
      endLine: 2,
      excerpt: "const b = 2;",
    });
    const onResolve = vi.fn();
    const running = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
      isRunning: true,
      activeTurnThreadIds: ["t1"],
      onResolveThread: onResolve,
    });
    fireEvent.click(
      running.getByRole("button", { name: "Open comment thread on line 2" }),
    );
    expect(
      within(running.getByTestId("comment-thread-panel")).getByRole("status")
        .textContent,
    ).toBe("Replying…");
    const resolve = running.getByRole("button", {
      name: "Resolve",
    }) as HTMLButtonElement;
    expect(resolve.disabled).toBe(true);
    cleanup();

    const idle = renderFrame({
      load: readyLoad(CONTENT),
      threads: [thread],
      isRunning: false,
      onResolveThread: onResolve,
    });
    fireEvent.click(
      idle.getByRole("button", { name: "Open comment thread on line 2" }),
    );
    expect(idle.getByText("No reply")).toBeTruthy();
    fireEvent.click(idle.getByRole("button", { name: "Resolve" }));
    expect(onResolve).toHaveBeenCalledWith("t1", true);
  });

  it("lists Outdated, Outside diff and Resolved threads in the collapsible header archive", () => {
    const source = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    );
    const outdated = makeThread({
      id: "t-outdated",
      startLine: 2,
      endLine: 2,
      excerpt: "this code no longer exists",
    });
    const outsideDiff = makeThread({
      id: "t-outside",
      startLine: 5,
      endLine: 6,
      excerpt: "line 6\nline 7",
    });
    const resolved = makeThread({
      id: "t-resolved",
      startLine: 12,
      endLine: 12,
      excerpt: "line 12",
      resolved: true,
    });
    const onResolve = vi.fn();
    const view = renderFrame({
      load: partialLoad(source, [1, 12]),
      threads: [outdated, outsideDiff, resolved],
      onResolveThread: onResolve,
    });

    const archive = view.getByTestId("file-threads-archive");
    const outdatedGroup = within(archive).getByTestId(
      "file-threads-group-outdated",
    );
    const outsideGroup = within(archive).getByTestId(
      "file-threads-group-outside-diff",
    );
    const resolvedGroup = within(archive).getByTestId(
      "file-threads-group-resolved",
    );
    expect(outdatedGroup.textContent).toContain("Outdated (1)");
    expect(outsideGroup.textContent).toContain("Outside diff (1)");
    expect(outsideGroup.textContent).toContain("Outside diff · L6");
    expect(resolvedGroup.textContent).toContain("Resolved (1)");

    const link = within(outsideGroup).getByRole("link", {
      name: "View full file",
      hidden: true,
    });
    expect(link.getAttribute("href")).toBe(fileViewHref("p", "s", "src/a.ts"));

    const reopen = within(resolvedGroup).getByRole("button", {
      name: "Reopen",
      hidden: true,
    });
    fireEvent.click(reopen);
    expect(onResolve).toHaveBeenCalledWith("t-resolved", false);

    // Resolved threads never show Replying… / No reply.
    expect(within(resolvedGroup).queryByText("No reply")).toBeNull();
  });

  it("treats open threads on an unreadable/deleted file as Outdated", () => {
    const thread = makeThread({
      startLine: 2,
      endLine: 2,
      excerpt: "const b = 2;",
    });
    const view = renderFrame({
      load: { status: "binary" },
      threads: [thread],
    });
    const archive = view.getByTestId("file-threads-archive");
    expect(archive.textContent).toContain("Outdated");
    expect(archive.textContent).not.toContain("Outside diff");
  });

  it("shows the resolve error alert and dismisses it", () => {
    const onDismiss = vi.fn();
    const view = renderFrame({
      load: readyLoad(CONTENT),
      resolveError: "Cannot resolve thread while the agent is running a turn.",
      onDismissResolveError: onDismiss,
    });
    const alert = view.getByRole("alert");
    expect(alert.getAttribute("data-testid")).toBe(
      "comment-thread-resolve-error",
    );
    expect(alert.textContent).toContain("Cannot resolve thread");
    fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("marks open thread lines in the Markdown preview and opens the panel from them", async () => {
    const markdown = [
      "# Doc",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "- alpha",
      "- beta",
    ].join("\n");
    const thread = makeThread({
      path: "docs/guide.md",
      startLine: 4,
      endLine: 4,
      excerpt: "const x = 1;",
    });
    const view = renderFrame({
      path: "docs/guide.md",
      load: readyLoad(markdown, "docs/guide.md"),
      threads: [thread],
    });

    const line4 = await waitFor(() =>
      view.getByRole("button", { name: "Line 4" }),
    );
    expect(line4.getAttribute("data-commented")).toBe("true");
    expect(line4.getAttribute("data-thread-open")).toBe("true");
    const marker = view.getByRole("button", {
      name: "Show comment thread on line 4",
    });
    expect(marker.getAttribute("title")).toBe("Show thread");
    fireEvent.click(marker);
    expect(
      view.getByRole("dialog", { name: "Comment thread on line 4" }),
    ).toBeTruthy();
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    cleanup();

    // A single click on a covered block opens the floating panel too.
    const blockThread = makeThread({
      path: "docs/guide.md",
      startLine: 1,
      endLine: 1,
      excerpt: "# Doc",
    });
    const blockView = renderFrame({
      path: "docs/guide.md",
      load: readyLoad(markdown, "docs/guide.md"),
      threads: [blockThread],
    });
    const blockMarker = await waitFor(() =>
      blockView.getByRole("button", {
        name: "Show comment thread on block starting at line 1",
      }),
    );
    expect(blockMarker.getAttribute("title")).toBe("Show thread");
    fireEvent.click(blockMarker);
    expect(
      blockView.getByRole("dialog", { name: "Comment thread on line 1" }),
    ).toBeTruthy();
  });

  it("scrolls to focusLine once the file is ready and highlights it", () => {
    const scrollSpy = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      const view = renderFrame({
        load: readyLoad(CONTENT),
        focusLine: 3,
      });
      expect(scrollSpy).toHaveBeenCalled();
      const line3 = view.container.querySelector<HTMLElement>(
        '[data-line-number="3"]',
      );
      expect(line3?.getAttribute("data-highlighted")).toBe("true");
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  it("resets the reply draft when switching between thread panels and prefills saved drafts", async () => {
    const threadA = makeThread({
      id: "t-a",
      startLine: 2,
      endLine: 2,
      excerpt: "const b = 2;",
    });
    const threadB = makeThread({
      id: "t-b",
      startLine: 4,
      endLine: 4,
      excerpt: "const d = 4;",
    });
    window.localStorage.setItem(
      pendingCommentsStorageKey("s"),
      JSON.stringify([
        {
          id: "draft-b",
          kind: "file",
          file: "src/a.ts",
          threadId: "t-b",
          startLine: 4,
          endLine: 4,
          lineText: "const d = 4;",
          text: "saved draft for B",
          createdAt: 1,
        },
      ]),
    );
    const view = renderFrame({
      load: readyLoad(CONTENT),
      threads: [threadA, threadB],
    });

    fireEvent.click(
      view.getByRole("button", { name: "Open comment thread on line 2" }),
    );
    let textarea = view.getByPlaceholderText("Reply…") as HTMLTextAreaElement;
    expect(textarea.value).toBe("");
    fireEvent.change(textarea, { target: { value: "typed for A" } });
    expect(textarea.value).toBe("typed for A");

    fireEvent.click(
      view.getByRole("button", { name: "Open comment thread on line 4" }),
    );
    await waitFor(() =>
      expect(
        view.getByRole("dialog", { name: "Comment thread on line 4" }),
      ).toBeTruthy(),
    );
    textarea = view.getByPlaceholderText("Reply…") as HTMLTextAreaElement;
    expect(textarea.value).toBe("saved draft for B");
  });
});
