/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  CodeViewFrame,
  type LoadState,
} from "@/components/code/file-browser/code-view-frame";
import {
  PendingCommentsProvider,
  usePendingComments,
} from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";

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

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  // The store persists pending comments per session id, so tests would
  // otherwise inherit each other's comments through localStorage.
  window.localStorage.clear();
});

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

function readyLoad(content: string): LoadState {
  return {
    status: "ready",
    sourceContent: content,
    lines: content.split("\n").map((line, index) => ({
      id: `${index + 1}`,
      content: line,
      tokens: [],
      oldLineNumber: null,
      newLineNumber: index + 1,
      changeKind: "unchanged" as const,
      navigationIndex: null,
    })),
  };
}

const CommentsProbe: React.FC = () => {
  const { comments } = usePendingComments();
  return (
    <ul data-testid="comments">
      {comments.map((comment) => (
        <li key={comment.id}>{`${comment.startLine}|${comment.lineText}|${comment.text}`}</li>
      ))}
    </ul>
  );
};

function renderFrame() {
  return render(
    <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
      <PendingCommentsProvider sessionId="s1">
        <CodeViewFrame
          path="docs/guide.md"
          load={readyLoad(CONTENT)}
          navigationCount={0}
          selectorForIndex={() => null}
          onBack={vi.fn()}
          project="proj"
          sessionId="s1"
          scope="tree"
        />
        <CommentsProbe />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );
}

async function writeComment(view: ReturnType<typeof renderFrame>, text: string) {
  const textarea = await waitFor(() => view.getByPlaceholderText("Leave a comment…"));
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.click(view.getByRole("button", { name: "Comment" }));
}

describe("Markdown preview line comments", () => {
  it("stores a comment on the exact code line inside a fence via double-click or gutter button", async () => {
    const view = renderFrame();

    // The fence opens on line 3, so its single code line is line 4.
    const line4 = await waitFor(() => view.getByRole("button", { name: "Line 4" }));
    fireEvent.click(line4);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    fireEvent.doubleClick(line4);
    await writeComment(view, "rename this");

    await waitFor(() => {
      expect(view.getByTestId("comments").textContent).toBe(
        "4|const x = 1;|rename this",
      );
    });
  });

  it("stores a comment on the exact table row", async () => {
    const view = renderFrame();

    // Header row is line 7, the delimiter line 8, so the body row is line 9.
    fireEvent.doubleClick(
      await waitFor(() => view.getByRole("row", { name: "Comment on line 9" })),
    );
    await writeComment(view, "wrong value");

    await waitFor(() => {
      expect(view.getByTestId("comments").textContent).toBe(
        "9|| 1 | 2 ||wrong value",
      );
    });
  });

  it("stores a comment on the exact list item", async () => {
    const view = renderFrame();

    // The list starts on line 11, so "beta" is line 12.
    fireEvent.doubleClick(
      await waitFor(() => view.getByRole("listitem", { name: "Comment on line 12" })),
    );
    await writeComment(view, "drop this one");

    await waitFor(() => {
      expect(view.getByTestId("comments").textContent).toBe(
        "12|- beta|drop this one",
      );
    });
  });

  it("keeps block-level comments working for prose via double-click or marker button", async () => {
    const view = renderFrame();

    fireEvent.click(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Add comment on block starting at line 1",
        }),
      ),
    );
    await writeComment(view, "retitle");

    await waitFor(() => {
      expect(view.getByTestId("comments").textContent).toBe("1|# Doc|retitle");
    });
  });
});
