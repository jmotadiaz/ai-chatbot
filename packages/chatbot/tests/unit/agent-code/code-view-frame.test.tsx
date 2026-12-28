/** @vitest-environment jsdom */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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

// jsdom lacks the CSS global the Textarea autosize effect probes.
vi.stubGlobal("CSS", { supports: () => true });
// The modal mounted on click fetches models / session model / skills.
vi.stubGlobal("fetch", () =>
  Promise.resolve({ ok: true, json: async () => ({ models: [] }) }),
);

const BUTTON = "Open markdown in a new coding agent session";

const readyLoad = (sourceContent: string): LoadState => ({
  status: "ready",
  sourceContent,
  lines: sourceContent.split("\n").map((content, index) => ({
    id: `${index + 1}`,
    content,
    tokens: [{ content, offset: 0 }] as unknown as DisplayLine["tokens"],
    oldLineNumber: null,
    newLineNumber: index + 1,
    changeKind: "unchanged",
    navigationIndex: null,
  })),
});

const CommentsProbe: React.FC = () => {
  const { comments } = usePendingComments();
  return <output data-testid="comments">{JSON.stringify(comments)}</output>;
};

const CONTENT = [
  "# Doc",
  "",
  "```ts",
  "const x = 1;",
  "```",
  "",
  "| a | b |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "- alpha",
  "- beta",
  "",
].join("\n");

const renderFrame = (
  path: string,
  load: unknown,
  scope: "tree" | "uncommitted" = "uncommitted",
) =>
  render(
    <CodingAgentSessionIdsProvider project="p" sessionId="s">
      <PendingCommentsProvider sessionId="s">
        <CodeViewFrame
          path={path}
          load={load as never}
          navigationCount={0}
          selectorForIndex={() => null}
          onBack={() => {}}
          project="p"
          sessionId="s"
          scope={scope}
        />
        <CommentsProbe />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

async function writeComment(
  view: ReturnType<typeof renderFrame>,
  text: string,
) {
  const textarea = await waitFor(() =>
    view.getByPlaceholderText("Leave a comment…"),
  );
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.click(view.getByRole("button", { name: "Comment" }));
}

function storedComments(view: ReturnType<typeof renderFrame>) {
  return JSON.parse(view.getByTestId("comments").textContent ?? "[]") as Array<
    Record<string, unknown>
  >;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("CodeViewFrame markdown-to-session button", () => {
  it("shows for a ready Markdown file in both the tree and diff scopes", () => {
    const source = "# Title\n\nBody";
    const tree = renderFrame("README.md", readyLoad(source), "tree");
    expect(tree.getByLabelText(BUTTON)).toBeTruthy();
    cleanup();

    const diff = renderFrame("README.md", readyLoad(source), "uncommitted");
    expect(diff.getByLabelText(BUTTON)).toBeTruthy();
  });

  it("is hidden for non-Markdown files and while loading", () => {
    const code = renderFrame("src/app.tsx", readyLoad("const x = 1;"));
    expect(code.queryByLabelText(BUTTON)).toBeNull();
    cleanup();

    const loading = renderFrame("README.md", { status: "loading" });
    expect(loading.queryByLabelText(BUTTON)).toBeNull();
  });

  it("opens the modal with the Markdown content on click", () => {
    const view = renderFrame("README.md", readyLoad("# Title\n\nBody"));
    fireEvent.click(view.getByLabelText(BUTTON));
    expect(
      screen.getByRole("dialog", { name: "New session from README.md" }),
    ).toBeTruthy();
  });
});

describe("CodeViewFrame markdown preview comments", () => {
  const renderPreview = () => renderFrame("docs/guide.md", readyLoad(CONTENT));

  it("stores a comment on the exact code line inside a fence via double-click or gutter button", async () => {
    const view = renderPreview();

    // The fence opens on line 3, so its single code line is line 4.
    const line4 = await waitFor(() =>
      view.getByRole("button", { name: "Line 4" }),
    );
    fireEvent.click(line4);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    fireEvent.doubleClick(line4);
    await writeComment(view, "rename this");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          startLine: 4,
          endLine: 4,
          lineText: "const x = 1;",
          text: "rename this",
        }),
      ]);
    });
  });

  it("stores a comment on the exact table row", async () => {
    const view = renderPreview();

    // Header row is line 7, the delimiter line 8, so the body row is line 9.
    fireEvent.doubleClick(
      await waitFor(() =>
        view.getByRole("row", { name: "Comment on line 9" }),
      ),
    );
    await writeComment(view, "wrong value");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          startLine: 9,
          endLine: 9,
          lineText: "| 1 | 2 |",
          text: "wrong value",
        }),
      ]);
    });
  });

  it("stores a comment on the exact list item", async () => {
    const view = renderPreview();

    // The list starts on line 11, so "beta" is line 12.
    fireEvent.doubleClick(
      await waitFor(() =>
        view.getByRole("listitem", { name: "Comment on line 12" }),
      ),
    );
    await writeComment(view, "drop this one");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          startLine: 12,
          endLine: 12,
          lineText: "- beta",
          text: "drop this one",
        }),
      ]);
    });
  });

  it("keeps block-level comments working for prose via double-click or marker button", async () => {
    const view = renderPreview();

    fireEvent.click(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Add comment on block starting at line 1",
        }),
      ),
    );
    await writeComment(view, "retitle");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          startLine: 1,
          endLine: 1,
          lineText: "# Doc",
          text: "retitle",
        }),
      ]);
    });
  });

  it("clears the comment selection when toggling Raw and Preview", async () => {
    const view = renderPreview();

    fireEvent.click(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Add comment on block starting at line 1",
        }),
      ),
    );
    await waitFor(() => {
      expect(view.getByPlaceholderText("Leave a comment…")).not.toBeNull();
    });

    fireEvent.click(view.getByLabelText("Raw"));
    await waitFor(() => {
      expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    });

    fireEvent.click(view.getByLabelText("Preview"));
    await waitFor(() => {
      expect(
        view.getByRole("button", {
          name: "Comment on Markdown block starting at line 1",
        }),
      ).not.toBeNull();
    });
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
  });

  it("edits a legacy start=end comment into a block range without duplicating it", async () => {
    window.localStorage.setItem(
      pendingCommentsStorageKey("s"),
      JSON.stringify([
        {
          id: "legacy-file-comment",
          file: "docs/guide.md",
          startLine: 1,
          endLine: 1,
          lineText: "First line",
          text: "old comment",
          createdAt: 100,
        },
      ]),
    );
    const content = "First line\nsecond line\n";
    const view = renderFrame("docs/guide.md", readyLoad(content), "tree");

    const marker = await waitFor(() =>
      view.getByRole("button", {
        name: "Edit comment on block starting at line 1",
      }),
    );
    fireEvent.click(marker);

    const textarea = await waitFor(() =>
      view.getByPlaceholderText("Leave a comment…"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("old comment");
    fireEvent.change(textarea, { target: { value: "updated range" } });
    fireEvent.click(view.getByRole("button", { name: "Update" }));

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          id: "legacy-file-comment",
          startLine: 1,
          endLine: 2,
          lineText: "First line\nsecond line",
          text: "updated range",
        }),
      ]);
    });
    expect(storedComments(view)).toHaveLength(1);
  });
});
