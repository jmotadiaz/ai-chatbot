/** @vitest-environment jsdom */
import { beforeEach, describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AgentResponse } from "@/components/code/agent-response";
import { TurnFilesChanged } from "@/components/code/turn-files-changed";
import {
  PendingCommentsProvider,
  usePendingComments,
} from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import {
  isResponseComment,
  pendingCommentsStorageKey,
} from "@/lib/features/code/pending-comments/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

class InertIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("IntersectionObserver", InertIntersectionObserver);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const wrap = (ui: React.ReactNode) => (
  <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
    <PendingCommentsProvider sessionId="s1">{ui}</PendingCommentsProvider>
  </CodingAgentSessionIdsProvider>
);

const ConnectedResponse: React.FC<{ content: string }> = ({ content }) => {
  const { comments } = usePendingComments();
  const responseComments = comments.filter(isResponseComment);
  return (
    <AgentResponse
      messageId="a-1"
      turnNumber={2}
      responseComments={responseComments}
    >
      {content}
    </AgentResponse>
  );
};

const CommentsProbe: React.FC = () => {
  const { comments } = usePendingComments();
  return <output data-testid="comments">{JSON.stringify(comments)}</output>;
};

function renderResponse(content: string) {
  return render(
    wrap(
      <>
        <ConnectedResponse content={content} />
        <CommentsProbe />
      </>,
    ),
  );
}

async function writeComment(
  view: ReturnType<typeof renderResponse>,
  text: string,
) {
  const textarea = await waitFor(() =>
    view.getByPlaceholderText("Leave a comment…"),
  );
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.click(view.getByRole("button", { name: "Add to message" }));
}

function storedComments(view: ReturnType<typeof renderResponse>) {
  return JSON.parse(view.getByTestId("comments").textContent ?? "[]") as Array<
    Record<string, unknown>
  >;
}

describe("AgentResponse file references", () => {
  it("routes file: links to the full-file view", async () => {
    const { container } = render(
      wrap(
        <AgentResponse>
          {"See [`src/a.ts`](file:src/a.ts) for details."}
        </AgentResponse>,
      ),
    );
    await waitFor(() => {
      const link = container.querySelector('[data-testid="agent-file-link"]');
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe(
        "/agent/code/proj/s1/files?scope=tree&file=src%2Fa.ts",
      );
    });
  });

  it("renders unsafe file references as plain text", async () => {
    const { container } = render(
      wrap(<AgentResponse>{"Bad [link](file:../outside.ts)."}</AgentResponse>),
    );
    await waitFor(() => {
      expect(container.textContent).toContain("link");
    });
    expect(container.querySelector('[data-testid="agent-file-link"]')).toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });

  it("keeps regular links external", async () => {
    const { container } = render(
      wrap(<AgentResponse>{"Docs at [example](https://example.com)."}</AgentResponse>),
    );
    await waitFor(() => {
      const link = container.querySelector("a");
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe("https://example.com");
      expect(link!.getAttribute("target")).toBe("_blank");
    });
  });
});

describe("AgentResponse response comments", () => {
  it("stores a response range on double-click (not single click) and via the marker button", async () => {
    const view = renderResponse(
      "First line\nsecond line\n\nSecond paragraph",
    );

    const firstBlock = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 1",
      }),
    );
    fireEvent.click(firstBlock);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    fireEvent.doubleClick(firstBlock);
    await writeComment(view, "tighten this paragraph");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          messageId: "a-1",
          turnNumber: 2,
          startLine: 1,
          endLine: 2,
          lineText: "First line\nsecond line",
          text: "tighten this paragraph",
        }),
      ]);
    });

    fireEvent.click(
      view.getByRole("button", {
        name: "Add comment on block starting at line 4",
      }),
    );
    await writeComment(view, "expand second paragraph");

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(2);
      expect(storedComments(view)[1]).toEqual(
        expect.objectContaining({
          startLine: 4,
          endLine: 4,
          lineText: "Second paragraph",
          text: "expand second paragraph",
        }),
      );
    });
  });

  it("comments an exact code line on double-click while preserving the copy control", async () => {
    const view = renderResponse("Before\n\n```ts\nconst x = 1;\n```");

    const copy = await waitFor(() => view.getByTitle("Copy Code"));
    expect(copy).not.toBeNull();
    const codeLine = await waitFor(() =>
      view.getByRole("button", { name: "Comment on line 4" }),
    );
    fireEvent.click(codeLine);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    fireEvent.doubleClick(codeLine);
    await writeComment(view, "rename this");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          startLine: 4,
          endLine: 4,
          lineText: "const x = 1;",
          text: "rename this",
        }),
      ]);
    });
  });

  it("anchors a list item to its source line rather than the whole list", async () => {
    const view = renderResponse("- alpha\n- beta");

    fireEvent.doubleClick(
      await waitFor(() =>
        view.getByRole("listitem", { name: "Comment on line 2" }),
      ),
    );
    await writeComment(view, "drop beta");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          startLine: 2,
          endLine: 2,
          lineText: "- beta",
          text: "drop beta",
        }),
      ]);
    });

    const editMarker = await waitFor(() =>
      view.getByRole("button", { name: "Edit comment on line 2" }),
    );
    expect(editMarker.className).toContain("opacity-100");
    fireEvent.click(editMarker);
    const textarea = await waitFor(() =>
      view.getByPlaceholderText("Leave a comment…"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("drop beta");
  });

  it("replaces the comment on the same anchor instead of creating duplicates", async () => {
    const view = renderResponse("# Title");

    fireEvent.doubleClick(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Comment on Markdown block starting at line 1",
        }),
      ),
    );
    await writeComment(view, "first version");

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(1);
      expect(storedComments(view)[0]?.text).toBe("first version");
    });

    fireEvent.doubleClick(
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 1",
      }),
    );
    const textarea = await waitFor(() =>
      view.getByPlaceholderText("Leave a comment…"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("first version");
    fireEvent.change(textarea, { target: { value: "updated version" } });
    fireEvent.click(view.getByRole("button", { name: "Update" }));

    await waitFor(() => {
      const comments = storedComments(view);
      expect(comments).toHaveLength(1);
      expect(comments[0]?.text).toBe("updated version");
    });
  });

  it("maintains accurate anchors across multiple sections without index drift", async () => {
    const markdown = [
      "### Alcance e interacción",
      "",
      "- Punto 1",
      "- Punto 2",
      "",
      "### Implementación y performance",
      "",
      "- Punto A",
      "",
      "### Veredicto",
      "",
      "Texto del veredicto final",
    ].join("\n");

    const view = renderResponse(markdown);

    const veredictoHeading = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 10",
      }),
    );
    fireEvent.doubleClick(veredictoHeading);
    await writeComment(view, "comentario en veredicto");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          startLine: 10,
          endLine: 10,
          lineText: "### Veredicto",
          text: "comentario en veredicto",
        }),
      ]);
    });

    const veredictoText = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 12",
      }),
    );
    fireEvent.doubleClick(veredictoText);
    await writeComment(view, "comentario en texto");

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(2);
    });
  });

  it("edits a legacy start=end comment into a block range without duplicating it", async () => {
    window.localStorage.setItem(
      pendingCommentsStorageKey("s1"),
      JSON.stringify([
        {
          id: "legacy-response-comment",
          kind: "response",
          messageId: "a-1",
          turnNumber: 2,
          startLine: 1,
          endLine: 1,
          lineText: "First line",
          text: "old comment",
          createdAt: 100,
        },
      ]),
    );

    const view = renderResponse("First line\nsecond line");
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
          id: "legacy-response-comment",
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

describe("TurnFilesChanged", () => {
  it("links each file to the diff view", () => {
    const { getByText, container } = render(
      wrap(
        <TurnFilesChanged
          files={[
            { path: "src/a.ts", status: "modified" },
            { path: "new.ts", status: "untracked" },
          ]}
        />,
      ),
    );
    expect(getByText("Files changed")).toBeDefined();
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]!.getAttribute("href")).toBe(
      "/agent/code/proj/s1/files?scope=uncommitted&file=src%2Fa.ts",
    );
    expect(links[1]!.getAttribute("href")).toBe(
      "/agent/code/proj/s1/files?scope=uncommitted&file=new.ts",
    );
  });

  it("renders nothing for an empty list", () => {
    const { container } = render(wrap(<TurnFilesChanged files={[]} />));
    expect(
      container.querySelector('[data-testid="turn-files-changed"]'),
    ).toBeNull();
  });
});
