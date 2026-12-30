/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { CommentThread } from "coding-agent/protocol";
import { DiffCodeView } from "@/components/code/file-browser/diff-code-view";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import { fileViewHref } from "@/lib/features/code/file-browser/file-links";
import type { FileDiff } from "@/lib/features/code/file-browser/types";

const fetchers = vi.hoisted(() => ({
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
      .map((line) =>
        line ? [{ content: line, offset: 0 }] : [],
      ),
}));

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

const FULL_SOURCE = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join(
  "\n",
);

const DIFF: FileDiff = {
  hunks: [
    {
      oldStart: 10,
      oldCount: 3,
      newStart: 10,
      newCount: 3,
      lines: [
        {
          kind: "context",
          content: "line 10",
          oldLineNumber: 10,
          newLineNumber: 10,
        },
        {
          kind: "context",
          content: "line 11",
          oldLineNumber: 11,
          newLineNumber: 11,
        },
        {
          kind: "context",
          content: "line 12",
          oldLineNumber: 12,
          newLineNumber: 12,
        },
      ],
    },
  ],
};

function makeThread(input: {
  id: string;
  startLine: number;
  endLine?: number;
  excerpt: string;
  resolved?: boolean;
}): CommentThread {
  return {
    id: input.id,
    anchor: {
      kind: "file",
      path: "src/a.ts",
      startLine: input.startLine,
      endLine: input.endLine ?? input.startLine,
      excerpt: input.excerpt,
    },
    resolved: input.resolved ?? false,
    messages: [
      {
        id: `${input.id}-m1`,
        author: "user",
        text: "Thread note",
        userMessageId: "u1",
        timestamp: 1,
      },
    ],
  };
}

function renderDiff(threads: readonly CommentThread[]) {
  return render(
    <CodingAgentSessionIdsProvider project="p" sessionId="s">
      <PendingCommentsProvider sessionId="s">
        <DiffCodeView
          path="src/a.ts"
          diff={DIFF}
          project="p"
          sessionId="s"
          commentThreads={threads}
        />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  fetchers.fetchFile.mockReset();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("DiffCodeView comment threads", () => {
  it("fetches the full file for non-Markdown files with threads and lists out-of-hunk threads without marking them outdated", async () => {
    fetchers.fetchFile.mockResolvedValue({
      kind: "file",
      content: FULL_SOURCE,
      language: "typescript",
    });
    const threads = [
      makeThread({
        id: "t-inline",
        startLine: 11,
        excerpt: "line 11",
      }),
      makeThread({
        id: "t-outside",
        startLine: 14,
        excerpt: "line 14",
      }),
      makeThread({
        id: "t-crosses",
        startLine: 9,
        endLine: 10,
        excerpt: "line 9\nline 10",
      }),
    ];
    const view = renderDiff(threads);

    await waitFor(() => {
      expect(fetchers.fetchFile).toHaveBeenCalledWith("p", "src/a.ts");
      expect(view.getByTestId("file-threads-archive")).toBeTruthy();
    });

    const line11 = view.getByRole("button", { name: "Line 11" });
    expect(line11.getAttribute("data-has-thread")).toBe("true");

    const archive = view.getByTestId("file-threads-archive");
    const outside = view.getByTestId("file-threads-group-outside-diff");
    expect(outside.textContent).toContain("Outside diff (2)");
    expect(outside.textContent).toContain("Outside diff · L14");
    expect(outside.textContent).toContain("Outside diff · L9");
    expect(archive.textContent).not.toContain("Outdated");
    expect(view.queryByTestId("file-threads-group-outdated")).toBeNull();

    const links = outside.querySelectorAll("a");
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]?.getAttribute("href")).toBe(
      fileViewHref("p", "s", "src/a.ts"),
    );
  });

  it("lists open threads as Outdated when the full file is binary, deleted or unreadable", async () => {
    fetchers.fetchFile.mockResolvedValue({ kind: "binary" });
    const view = renderDiff([
      makeThread({ id: "t-1", startLine: 11, excerpt: "line 11" }),
      makeThread({ id: "t-2", startLine: 14, excerpt: "line 14" }),
    ]);

    await waitFor(() => {
      const outdated = view.getByTestId("file-threads-group-outdated");
      expect(outdated.textContent).toContain("Outdated (2)");
    });
    expect(view.queryByTestId("file-threads-group-outside-diff")).toBeNull();
  });
});
