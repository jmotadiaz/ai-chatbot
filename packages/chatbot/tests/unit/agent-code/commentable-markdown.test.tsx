/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemedToken } from "shiki";
import {
  CommentableMarkdown,
  type CommentableMarkdownProps,
} from "@/components/code/commentable-markdown";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderMarkdown(
  props: Partial<CommentableMarkdownProps> & { content: string },
) {
  const { onSelectRange: providedHandler, ...rest } = props;
  const onSelectRange = vi.fn<CommentableMarkdownProps["onSelectRange"]>();
  const view = render(
    <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
      <CommentableMarkdown
        commentedStartLines={new Set()}
        selectedLine={null}
        {...rest}
        onSelectRange={providedHandler ?? onSelectRange}
      />
    </CodingAgentSessionIdsProvider>,
  );
  return { view, onSelectRange };
}

describe("CommentableMarkdown anchors", () => {
  it("selects a block range on double-click or marker click, not on single click", async () => {
    const { view, onSelectRange } = renderMarkdown({
      content: "First line\nsecond line\n\nAnother paragraph",
    });

    const block = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 1",
      }),
    );
    fireEvent.click(block);
    expect(onSelectRange).not.toHaveBeenCalled();

    fireEvent.doubleClick(block);
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 1, end: 2 },
      block.querySelector("[data-comment-marker='1']"),
      "bottom-left",
    );

    const marker = view.getByRole("button", {
      name: "Add comment on block starting at line 4",
    });
    fireEvent.click(marker);
    expect(onSelectRange).toHaveBeenLastCalledWith(
      { start: 4, end: 4 },
      marker,
      "bottom-left",
    );
  });

  it("renders the className on the outer container", () => {
    const { view } = renderMarkdown({
      content: "Paragraph",
      className: "custom-preview",
    });

    expect(view.getByTestId("commentable-markdown").className).toContain(
      "custom-preview",
    );
  });

  it("anchors code lines to their exact source line with a header and copy control", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { view, onSelectRange } = renderMarkdown({
      content: "# Title\n\n```ts\nconst x = 1;\nconst y = 2;\n```\n",
    });

    const line5 = view.getByRole("button", { name: "Line 5" });
    expect(line5.getAttribute("data-line-number")).toBe("5");
    expect(view.queryByRole("button", { name: "Line 3" })).toBeNull();

    fireEvent.click(line5);
    expect(onSelectRange).not.toHaveBeenCalled();
    fireEvent.doubleClick(line5);
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 5, end: 5 },
      line5.querySelector("[data-line-comment-marker]"),
      "bottom-right",
    );

    const line4Marker = view.getByRole("button", {
      name: "Add comment on line 4",
    });
    fireEvent.click(line4Marker);
    expect(onSelectRange).toHaveBeenLastCalledWith(
      { start: 4, end: 4 },
      line4Marker,
      "bottom-right",
    );

    fireEvent.click(view.getByTitle("Copy Code"));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("const x = 1;\nconst y = 2;");
    });
  });

  it("falls back to selection-based copy when the clipboard API rejects", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });
    const { view } = renderMarkdown({
      content: "```ts\nconst x = 1;\n```",
      showCodeLineNumbers: false,
    });

    fireEvent.click(view.getByTitle("Copy Code"));
    await waitFor(() => {
      expect(execCommand).toHaveBeenCalledWith("copy");
    });
  });

  it("hides the gutter line numbers when showCodeLineNumbers is false but keeps lines commentable", () => {
    const { view, onSelectRange } = renderMarkdown({
      content: "```ts\nconst x = 1;\n```",
      showCodeLineNumbers: false,
    });

    const line = view.getByRole("button", { name: "Comment on line 2" });
    expect(line.getAttribute("data-line-number")).toBe("2");
    expect(view.queryByRole("button", { name: "Line 2" })).toBeNull();
    expect(view.container.querySelector("[data-line-comment-marker]")).toBeNull();

    fireEvent.doubleClick(line);
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 2, end: 2 },
      line,
      "bottom-left",
    );
  });

  it("updates commented markers, selection and Shiki tokens through Response's memo", async () => {
    const content = "```ts\nconst x = 1;\n```";
    const { view } = renderMarkdown({
      content,
      commentedStartLines: new Set(),
      selectedLine: null,
    });

    const line = await waitFor(() =>
      view.getByRole("button", { name: "Line 2" }),
    );
    expect(line.getAttribute("data-commented")).toBeNull();
    expect(line.getAttribute("data-selected")).toBeNull();

    view.rerender(
      <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
        <CommentableMarkdown
          content={content}
          commentedStartLines={new Set([2])}
          selectedLine={2}
          onSelectRange={vi.fn()}
        />
      </CodingAgentSessionIdsProvider>,
    );

    const updatedLine = view.getByRole("button", { name: "Line 2" });
    expect(updatedLine.getAttribute("data-commented")).toBe("true");
    expect(updatedLine.getAttribute("data-selected")).toBe("true");

    // Shiki resolves asynchronously; the context update must cross the memo
    // even though the Markdown content string never changed.
    await waitFor(() => {
      const coloured = updatedLine.querySelectorAll("span[style*='color']");
      expect(coloured.length).toBeGreaterThan(1);
    });
    expect(updatedLine.textContent).toContain("const x = 1;");
  });

  it("uses tokensByLine as the initial highlight and keeps it in sync through the memo", () => {
    const content = "```ts\nconst x = 1;\n```";
    const firstTokens = [
      { content: "const", offset: 0, color: "#112233" },
      { content: " x", offset: 5, color: "#445566" },
    ] as ThemedToken[];
    const { view } = renderMarkdown({
      content,
      tokensByLine: new Map([[2, firstTokens]]),
    });

    const line = view.getByRole("button", { name: "Line 2" });
    const spans = () => [
      ...line.querySelectorAll<HTMLElement>("span[style*='color']"),
    ];
    expect(spans()[0]?.style.color).toBe("rgb(17, 34, 51)");

    view.rerender(
      <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
        <CommentableMarkdown
          content={content}
          commentedStartLines={new Set()}
          selectedLine={null}
          onSelectRange={vi.fn()}
          tokensByLine={
            new Map([
              [
                2,
                [
                  { content: "const", offset: 0, color: "#abcdef" },
                ] as ThemedToken[],
              ],
            ])
          }
        />
      </CodingAgentSessionIdsProvider>,
    );

    expect(spans()[0]?.style.color).toBe("rgb(171, 205, 239)");
  });

  it("anchors table rows and list items to their exact source line and syncs selection", async () => {
    const content = [
      "Intro",
      "",
      "| a | b |",
      "| --- | --- |",
      "| 1 | 2 |",
      "| 3 | 4 |",
      "",
      "- first",
      "- second",
    ].join("\n");
    const { view, onSelectRange } = renderMarkdown({ content });

    const row = await waitFor(() =>
      view.getByRole("row", { name: "Comment on line 6" }),
    );
    fireEvent.click(row);
    expect(onSelectRange).not.toHaveBeenCalled();
    fireEvent.doubleClick(row);
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 6, end: 6 },
      row,
      "bottom-left",
    );
    expect(onSelectRange).not.toHaveBeenCalledWith(
      { start: 3, end: 5 },
      expect.anything(),
      expect.anything(),
    );

    const item = await waitFor(() =>
      view.getByRole("listitem", { name: "Comment on line 9" }),
    );
    fireEvent.doubleClick(item);
    expect(onSelectRange).toHaveBeenLastCalledWith(
      { start: 9, end: 9 },
      item,
      "bottom-left",
    );

    view.rerender(
      <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
        <CommentableMarkdown
          content={content}
          commentedStartLines={new Set([6, 9])}
          selectedLine={6}
          onSelectRange={onSelectRange}
        />
      </CodingAgentSessionIdsProvider>,
    );

    const selectedRow = view.getByRole("row", { name: "Comment on line 6" });
    expect(selectedRow.getAttribute("data-selected")).toBe("true");
    expect(selectedRow.getAttribute("data-commented")).toBe("true");
    const commentedItem = view.getByRole("listitem", {
      name: "Comment on line 9",
    });
    expect(commentedItem.getAttribute("data-commented")).toBe("true");
    expect(
      view.getByRole("button", { name: "Edit comment on line 9" }).className,
    ).toContain("opacity-100");

    view.rerender(
      <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
        <CommentableMarkdown
          content={content}
          commentedStartLines={new Set([6, 9])}
          selectedLine={9}
          onSelectRange={onSelectRange}
        />
      </CodingAgentSessionIdsProvider>,
    );
    const selectedItem = view.getByRole("listitem", {
      name: "Comment on line 9",
    });
    expect(selectedItem.getAttribute("data-selected")).toBe("true");
    expect(view.container.querySelector("[data-comment-composer]")).toBeNull();
  });

  it("anchors nested list items without selecting the parent and does not duplicate line 1 markers", async () => {
    const onSelectRange = vi.fn();
    const { view } = renderMarkdown({
      content: "- outer\n  - inner\n",
      onSelectRange,
    });

    const inner = await waitFor(() =>
      view.getByRole("listitem", { name: "Comment on line 2" }),
    );
    fireEvent.doubleClick(inner);
    expect(onSelectRange).toHaveBeenCalledTimes(1);
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 2, end: 2 },
      inner,
      "bottom-left",
    );

    cleanup();
    const { view: commented } = renderMarkdown({
      content: "Intro\n\n- first\n- second\n- third\n",
      commentedStartLines: new Set([3, 4]),
    });
    const secondMarker = await waitFor(() =>
      commented.getByRole("button", { name: "Edit comment on line 4" }),
    );
    expect(secondMarker).toBeTruthy();
    expect(
      commented.queryByRole("button", { name: "Edit comment on line 3" }),
    ).toBeNull();
    expect(
      commented.getByRole("button", {
        name: "Edit comment on block starting at line 3",
      }),
    ).toBeTruthy();
  });

  it("ignores double-clicks and key presses on interactive descendants", async () => {
    const { view, onSelectRange } = renderMarkdown({
      content: "Paragraph with [docs](https://example.com)",
    });

    const link = await waitFor(() =>
      view.getByRole("link", { name: "docs" }),
    );
    fireEvent.doubleClick(link);
    fireEvent.keyDown(link, { key: "Enter" });
    expect(onSelectRange).not.toHaveBeenCalled();

    const block = view.getByRole("button", {
      name: "Comment on Markdown block starting at line 1",
    });
    fireEvent.keyDown(block, { key: "Enter" });
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 1, end: 1 },
      block.querySelector("[data-comment-marker='1']"),
      "bottom-left",
    );
  });

  it("routes links through the session ids and resolves note links against noteLinkBasePath", async () => {
    const { view } = renderMarkdown({
      content: [
        "[Open file](file:src/app.ts)",
        "",
        "[Chus](<../../personas/Chus.md>)",
        "",
        "[Escape](<../../../outside.md>)",
      ].join("\n"),
      noteLinkBasePath: "proyectos/Foo/Foo.md",
    });

    await waitFor(() => {
      expect(view.getByTestId("agent-file-link").getAttribute("href")).toBe(
        "/agent/code/proj/s1/files?scope=tree&file=src%2Fapp.ts",
      );
    });
    expect(view.getByTestId("agent-note-link").getAttribute("href")).toBe(
      "/agent/code/proj/s1/files?scope=tree&file=personas%2FChus.md",
    );
    expect(view.getByText("Escape")).toBeTruthy();
    expect(view.queryByRole("link", { name: "Escape" })).toBeNull();

    cleanup();
    const { view: external } = renderMarkdown({
      content: "[Chus](<../../../personas/Chus.md>)",
    });
    const link = await waitFor(() =>
      external.getByRole("link", { name: "Chus" }),
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(external.queryByTestId("agent-note-link")).toBeNull();
  });
});

describe("CommentableMarkdown open response threads", () => {
  it("marks open-thread lines, reflects expansion on the marker and renders the block footer", async () => {
    const onSelectRange = vi.fn<CommentableMarkdownProps["onSelectRange"]>();
    const renderFooter = (block: { start: number }) =>
      block.start === 1 ? (
        <div data-testid="block-footer">thread under block 1</div>
      ) : null;

    const { view } = renderMarkdown({
      content: "First paragraph\n\nSecond paragraph",
      openThreadLines: new Set([1]),
      expandedThreadLines: new Set([1]),
      renderBlockFooter: renderFooter,
      onSelectRange,
    });

    const block = await waitFor(() =>
      view.container.querySelector<HTMLElement>('[data-comment-block="1"]'),
    );
    expect(block?.getAttribute("data-commented")).toBe("true");
    expect(block?.getAttribute("data-thread-open")).toBe("true");
    expect(block?.getAttribute("aria-expanded")).toBe("true");
    const marker = view.getByRole("button", {
      name: "Collapse comment thread on block starting at line 1",
    });
    expect(marker.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByTestId("block-footer").textContent).toContain(
      "thread under block 1",
    );
    expect(
      block?.nextElementSibling?.getAttribute("data-testid"),
    ).toBe("block-footer");

    fireEvent.click(marker);
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 1, end: 1 },
      marker,
      "bottom-left",
    );

    // Keyboard activation on the block routes through the same callback.
    onSelectRange.mockClear();
    fireEvent.keyDown(block!, { key: " " });
    expect(onSelectRange).toHaveBeenCalledWith(
      { start: 1, end: 1 },
      block?.querySelector("[data-comment-marker='1']"),
      "bottom-left",
    );

    view.rerender(
      <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
        <CommentableMarkdown
          content="First paragraph\n\nSecond paragraph"
          commentedStartLines={new Set()}
          selectedLine={null}
          onSelectRange={onSelectRange}
          openThreadLines={new Set([1])}
          expandedThreadLines={new Set()}
          renderBlockFooter={renderFooter}
        />
      </CodingAgentSessionIdsProvider>,
    );

    expect(
      view.getByRole("button", {
        name: "Show comment thread on block starting at line 1",
      }).getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      view.container
        .querySelector('[data-comment-block="1"]')
        ?.getAttribute("data-commented"),
    ).toBe("true");
  });
});

describe("CommentableMarkdown heading rhythm", () => {
  it("renders headings without Streamdown's margins and gaps later sections only", async () => {
    const { view } = renderMarkdown({
      content: "Intro\n\n## Next section\n\nBody",
    });

    const heading = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>(
        'h2[data-streamdown="heading-2"]',
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(heading.className).toContain("my-0");
    expect(heading.className).not.toContain("mt-6");

    const blocks = view.container.querySelectorAll<HTMLElement>(
      "[data-comment-block]",
    );
    expect(blocks).toHaveLength(3);
    expect(blocks[0]?.className).not.toContain("mt-3.5");
    expect(blocks[1]?.className).toContain("mt-3.5");
    expect(blocks[2]?.className).not.toContain("mt-3.5");
  });
});

describe("CommentableMarkdown mermaid diagrams", () => {
  it("renders mermaid through Pele as a block and keeps ordinary fences as line rows", async () => {
    const canvasSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);
    const { view, onSelectRange } = renderMarkdown({
      content: [
        "# Diagram",
        "",
        "```mermaid",
        "flowchart LR",
        '  A["Client"] --> B["Worker"]',
        "```",
        "",
        "```ts",
        "const x = 1;",
        "```",
      ].join("\n"),
    });

    try {
      const svg = await waitFor(
        () => {
          const el = view.container.querySelector(
            '[data-streamdown="mermaid-block"] [data-streamdown="mermaid"] svg.pele',
          );
          expect(el).not.toBeNull();
          return el as SVGElement;
        },
        { timeout: 3000 },
      );

      expect(svg.classList.contains("pele-flowchart")).toBe(true);
      expect(svg.textContent).toContain("Client");
      expect(svg.textContent).toContain("Worker");

      const marker = view.getByRole("button", {
        name: "Add comment on block starting at line 3",
      });
      fireEvent.click(marker);
      expect(onSelectRange).toHaveBeenCalledWith(
        { start: 3, end: 6 },
        marker,
        "bottom-left",
      );

      onSelectRange.mockClear();
      const mermaidBlock = view.container.querySelector(
        '[data-streamdown="mermaid-block"]',
      ) as HTMLElement;
      const copyButton = within(mermaidBlock).getByRole("button", {
        name: "Copy Code",
      });
      fireEvent.keyDown(copyButton, { key: "Enter" });
      expect(onSelectRange).not.toHaveBeenCalled();

      // Ordinary fenced code blocks render as commentable line rows (line 9).
      expect(view.getByRole("button", { name: "Line 9" })).toBeTruthy();
      expect(view.queryByRole("button", { name: "Line 4" })).toBeNull();
    } finally {
      canvasSpy.mockRestore();
    }
  });
});
