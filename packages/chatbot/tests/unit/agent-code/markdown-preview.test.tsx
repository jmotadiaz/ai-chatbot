/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FileBrowserProvider,
  useFileBrowser,
} from "@/components/code/file-browser/file-browser-provider";
import type { FileBrowserState } from "@/components/code/file-browser/types";
import {
  MarkdownPreview,
  markdownBlocks,
} from "@/components/code/file-browser/markdown-preview";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(cleanup);

describe("markdownBlocks", () => {
  it("keeps the source line for each rendered Markdown block", () => {
    const blocks = markdownBlocks(
      "# Title\n\nA paragraph.\n\n- first\n- second\n\n```ts\nconst x = 1;\n```\n",
    );

    expect(blocks.map(({ lineNumber }) => lineNumber)).toEqual([1, 3, 5, 8]);
    expect(blocks.map(({ kind }) => kind)).toEqual([
      "other",
      "other",
      "list",
      "code",
    ]);
    expect(blocks[0]?.content).toBe("# Title\n\n");
    expect(blocks[1]?.content).toContain("A paragraph.");
    expect(blocks[2]?.content).toContain("- second");
    expect(blocks[3]?.content).toContain("const x = 1;");
  });

  it("selects the source line on double-click or marker button click (not single click on text)", () => {
    const onSelectLine = vi.fn();
    const view = render(
      <MarkdownPreview
        content={"# Title\n\nParagraph"}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={onSelectLine}
      />,
    );

    const block = view.getByRole("button", {
      name: "Comment on Markdown block starting at line 3",
    });
    fireEvent.click(block);
    expect(onSelectLine).not.toHaveBeenCalled();

    fireEvent.doubleClick(block);
    expect(onSelectLine).toHaveBeenCalledWith(
      3,
      block.querySelector("[data-comment-marker='3']"),
      "bottom-left",
    );

    const marker = view.getByRole("button", {
      name: "Add comment on block starting at line 1",
    });
    fireEvent.click(marker);
    expect(onSelectLine).toHaveBeenCalledWith(1, marker, "bottom-left");
    expect(view.getByTestId("markdown-preview").className).toContain(
      "space-y-3",
    );
  });

  it("anchors a comment to the double-clicked line or single-clicked gutter inside a fenced code block", () => {
    const onSelectLine = vi.fn();
    const view = render(
      <MarkdownPreview
        content={"# Title\n\n```ts\nconst x = 1;\nconst y = 2;\n```\n"}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={onSelectLine}
      />,
    );

    // The fence sits on line 3, so its two code lines are 4 and 5.
    const line5 = view.getByRole("button", { name: "Line 5" });
    fireEvent.click(line5);
    expect(onSelectLine).not.toHaveBeenCalled();

    fireEvent.doubleClick(line5);
    expect(onSelectLine).toHaveBeenCalledWith(
      5,
      line5.querySelector("[data-line-comment-marker]"),
      "bottom-right",
    );

    const line4Marker = view.getByRole("button", {
      name: "Add comment on line 4",
    });
    fireEvent.click(line4Marker);
    expect(onSelectLine).toHaveBeenCalledWith(4, line4Marker, "bottom-right");
    expect(view.getByRole("button", { name: "Line 4" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Line 3" })).toBeNull();
  });

  it("marks the selected code line without injecting an inline composer", () => {
    const view = render(
      <MarkdownPreview
        content={"```ts\nconst x = 1;\nconst y = 2;\n```\n"}
        commentsByLine={new Map()}
        selectedLine={3}
        onSelectLine={vi.fn()}
      />,
    );

    expect(
      view.getByRole("button", { name: "Line 3" }).getAttribute("data-selected"),
    ).toBe("true");
    expect(view.container.querySelector("[data-comment-composer]")).toBeNull();
  });

  it("anchors a comment to the double-clicked table row", async () => {
    const onSelectLine = vi.fn();
    const view = render(
      <MarkdownPreview
        content={"Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n"}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={onSelectLine}
      />,
    );

    // The header row is line 3, the delimiter line 4, so the body rows are 5-6.
    const row = await waitFor(() =>
      view.getByRole("row", { name: "Comment on line 6" }),
    );
    fireEvent.click(row);
    expect(onSelectLine).not.toHaveBeenCalled();

    fireEvent.doubleClick(row);

    expect(onSelectLine).toHaveBeenCalledWith(6, row, "bottom-left");
    expect(onSelectLine).not.toHaveBeenCalledWith(3, expect.anything(), expect.anything());
  });

  it("keeps table rows in sync with the selection despite Streamdown's memo", async () => {
    const content = "| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    const view = render(
      <MarkdownPreview
        content={content}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={vi.fn()}
      />,
    );

    const row = await waitFor(() =>
      view.getByRole("row", { name: "Comment on line 3" }),
    );
    expect(row.getAttribute("data-selected")).toBeNull();

    view.rerender(
      <MarkdownPreview
        content={content}
        commentsByLine={new Map()}
        selectedLine={3}
        onSelectLine={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(
        view
          .getByRole("row", { name: "Comment on line 3" })
          .getAttribute("data-selected"),
      ).toBe("true");
    });
    expect(view.container.querySelector("[data-line-composer]")).toBeNull();
  });

  it("anchors a comment to the double-clicked list item", async () => {
    const onSelectLine = vi.fn();
    const view = render(
      <MarkdownPreview
        content={"Intro\n\n- first\n- second\n- third\n"}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={onSelectLine}
      />,
    );

    const item = await waitFor(() =>
      view.getByRole("listitem", { name: "Comment on line 4" }),
    );
    fireEvent.click(item);
    expect(onSelectLine).not.toHaveBeenCalled();

    fireEvent.doubleClick(item);

    expect(onSelectLine).toHaveBeenCalledWith(4, item, "bottom-left");
    expect(onSelectLine).not.toHaveBeenCalledWith(3, expect.anything(), expect.anything());
  });

  it("anchors a nested list item without selecting its parent", async () => {
    const onSelectLine = vi.fn();
    const view = render(
      <MarkdownPreview
        content={"- outer\n  - inner\n"}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={onSelectLine}
      />,
    );

    const inner = await waitFor(() =>
      view.getByRole("listitem", { name: "Comment on line 2" }),
    );
    fireEvent.doubleClick(inner);

    expect(onSelectLine).toHaveBeenCalledTimes(1);
    expect(onSelectLine).toHaveBeenCalledWith(2, inner, "bottom-left");
  });

  it("highlights the selected list item without injecting an inline composer row", async () => {
    const view = render(
      <MarkdownPreview
        content={"Intro\n\n- first\n- second\n- third\n"}
        commentsByLine={new Map()}
        selectedLine={4}
        onSelectLine={vi.fn()}
      />,
    );

    const second = await waitFor(() =>
      view.getByRole("listitem", { name: "Comment on line 4" }),
    );
    const third = view.getByRole("listitem", { name: "Comment on line 5" });
    expect(second.getAttribute("data-selected")).toBe("true");
    expect(second.nextElementSibling).toBe(third);
    expect(view.container.querySelector("li[data-line-composer]")).toBeNull();
    const marker = view.getByRole("button", { name: "Add comment on line 4" });
    expect(marker.className).toContain("opacity-100");
    expect(marker.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows a comment bubble on a commented non-first list item without duplicating line 1", async () => {
    const onSelectLine = vi.fn();
    const view = render(
      <MarkdownPreview
        content={"Intro\n\n- first\n- second\n- third\n"}
        commentsByLine={new Map([[3, { id: "c1" }], [4, { id: "c2" }]])}
        selectedLine={null}
        onSelectLine={onSelectLine}
      />,
    );

    const secondMarker = await waitFor(() =>
      view.getByRole("button", { name: "Edit comment on line 4" }),
    );
    expect(secondMarker.className).toContain("opacity-100");
    fireEvent.click(secondMarker);
    expect(onSelectLine).toHaveBeenCalledWith(4, secondMarker, "bottom-left");

    // Line 3 is covered by the list block's own marker button, not duplicated inside <li>.
    expect(
      view.queryByRole("button", { name: "Edit comment on line 3" }),
    ).toBeNull();
    expect(
      view.getByRole("button", { name: "Edit comment on block starting at line 3" }),
    ).toBeTruthy();
  });

  it("highlights the selected table row without injecting an inline composer row", async () => {
    const view = render(
      <MarkdownPreview
        content={"Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n"}
        commentsByLine={new Map()}
        selectedLine={6}
        onSelectLine={vi.fn()}
      />,
    );

    const row = await waitFor(() =>
      view.getByRole("row", { name: "Comment on line 6" }),
    );
    expect(row.getAttribute("data-selected")).toBe("true");
    expect(view.container.querySelector("tr[data-line-composer]")).toBeNull();
  });

  it("keeps the marker button visible while a block is selected", async () => {
    const view = render(
      <MarkdownPreview
        content={"Paragraph text\n"}
        commentsByLine={new Map()}
        selectedLine={1}
        onSelectLine={vi.fn()}
      />,
    );

    const marker = await waitFor(() =>
      view.getByRole("button", {
        name: "Add comment on block starting at line 1",
      }),
    );
    expect(marker.className).not.toContain("hidden");
    expect(marker.className).toContain("opacity-100");
    expect(marker.getAttribute("aria-expanded")).toBe("true");
  });

  it("does not select a line when a link inside an item is clicked", async () => {
    const onSelectLine = vi.fn();
    const view = render(
      <FileBrowserProvider project="proj" sessionId="s1">
        <MarkdownPreview
          content={"- [docs](https://example.com)\n"}
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={onSelectLine}
        />
      </FileBrowserProvider>,
    );

    fireEvent.doubleClick(
      await waitFor(() => view.getByRole("link", { name: "docs" })),
    );

    expect(onSelectLine).not.toHaveBeenCalled();
  });

  it("highlights a fenced block with its own language", async () => {
    const view = render(
      <MarkdownPreview
        content={"```ts\nconst x = 1;\n```\n"}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={vi.fn()}
      />,
    );

    const line = view.getByRole("button", { name: "Line 2" });
    // The Markdown grammar leaves fence bodies as one uncoloured run, so more
    // than one coloured token means the TypeScript grammar was applied.
    await waitFor(() => {
      const coloured = [...line.querySelectorAll("span[style*='color']")];
      expect(coloured.length).toBeGreaterThan(1);
    });
    expect(line.textContent).toContain("const x = 1;");
  });

  it("routes file references through the file browser", async () => {
    const view = render(
      <FileBrowserProvider project="proj" sessionId="s1">
        <MarkdownPreview
          content="[Open file](file:src/app.ts)"
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={vi.fn()}
        />
      </FileBrowserProvider>,
    );

    await waitFor(() => {
      expect(view.getByTestId("agent-file-link").getAttribute("href")).toBe(
        "/agent/code/proj/s1/files?scope=tree&file=src%2Fapp.ts",
      );
    });
  });

  it("routes note links through the file browser when a file is previewed", async () => {
    const view = render(
      <FileBrowserProvider project="proj" sessionId="s1">
        <MarkdownPreview
          content="[Chus](<../../personas/Chus.md>)"
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={vi.fn()}
          containerPath="proyectos/Foo/Foo.md"
        />
      </FileBrowserProvider>,
    );

    const link = await waitFor(() => view.getByTestId("agent-note-link"));
    expect(link.getAttribute("href")).toBe(
      "/agent/code/proj/s1/files?scope=tree&file=personas%2FChus.md",
    );
  });

  it("applies the note link's location to the store on click", async () => {
    const snapshots: FileBrowserState[] = [];
    const Probe: React.FC = () => {
      const { state } = useFileBrowser();
      snapshots.push(state);
      return null;
    };
    const view = render(
      <FileBrowserProvider project="proj" sessionId="s1">
        <Probe />
        <MarkdownPreview
          content="[Chus](<../../personas/Chus.md>)"
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={vi.fn()}
          containerPath="proyectos/Foo/Foo.md"
        />
      </FileBrowserProvider>,
    );

    fireEvent.click(await waitFor(() => view.getByTestId("agent-note-link")));

    const after = snapshots[snapshots.length - 1];
    expect(after?.scope).toBe("tree");
    expect(after?.activeFile).toBe("personas/Chus.md");
    expect(after?.pathStack).toEqual(["personas"]);
  });

  it("renders unsafe note links as text", async () => {
    const view = render(
      <FileBrowserProvider project="proj" sessionId="s1">
        <MarkdownPreview
          content="[Escape](<../../../outside.md>)"
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={vi.fn()}
          containerPath="proyectos/Foo/Foo.md"
        />
      </FileBrowserProvider>,
    );

    await waitFor(() => view.getByText("Escape"));
    expect(view.queryByTestId("agent-note-link")).toBeNull();
    expect(view.queryByRole("link", { name: "Escape" })).toBeNull();
  });

  it("keeps note links external outside the file browser preview", async () => {
    const view = render(
      <FileBrowserProvider project="proj" sessionId="s1">
        <MarkdownPreview
          content="[Chus](<../../../personas/Chus.md>)"
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={vi.fn()}
        />
      </FileBrowserProvider>,
    );

    const link = await waitFor(() => view.getByRole("link", { name: "Chus" }));
    expect(link.getAttribute("target")).toBe("_blank");
    expect(view.queryByTestId("agent-note-link")).toBeNull();
  });
});

describe("MarkdownPreview heading rhythm", () => {
  const renderPreview = (content: string) =>
    render(
      <MarkdownPreview
        content={content}
        commentsByLine={new Map()}
        selectedLine={null}
        onSelectLine={vi.fn()}
      />,
    );

  it("renders headings without Streamdown's block margins, so they hug their anchor", async () => {
    const view = renderPreview("# Title\n\nBody");

    const heading = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>(
        'h1[data-streamdown="heading-1"]',
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });

    expect(heading.className).toContain("my-0");
    expect(heading.className).not.toContain("mt-6");
  });

  it("separates a section heading from the block above it", async () => {
    const view = renderPreview("Intro\n\n## Next section\n\nBody");

    const blocks = await waitFor(() => {
      const found = view.container.querySelectorAll<HTMLElement>(
        "[data-comment-anchor]",
      );
      expect(found).toHaveLength(3);
      return found;
    });

    // The prose block and the later section heading render differently: only
    // the heading opens a new section and earns the extra gap.
    expect(blocks[0]?.className).not.toContain("mt-3.5");
    expect(blocks[1]?.className).toContain("mt-3.5");
    expect(blocks[2]?.className).not.toContain("mt-3.5");
  });
});

describe("MarkdownPreview mermaid diagrams", () => {
  it("renders fenced mermaid blocks with Pele while keeping other code blocks as line rows", async () => {
    // jsdom logs "Not implemented" when Pele probes canvas 2D for text width;
    // returning null lets Pele fall back cleanly to its built-in table measurer.
    const canvasSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);
    const onSelectLine = vi.fn();

    try {
      const content = [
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
      ].join("\n");

      const view = render(
        <MarkdownPreview
          content={content}
          commentsByLine={new Map()}
          selectedLine={null}
          onSelectLine={onSelectLine}
        />,
      );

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

      // Mermaid block remains commentable as a block anchored to its opening fence (line 3).
      const marker = view.getByRole("button", {
        name: "Add comment on block starting at line 3",
      });
      fireEvent.click(marker);
      expect(onSelectLine).toHaveBeenCalledWith(3, marker, "bottom-left");

      // Keyboard activation of controls inside the diagram must not trigger block commenting.
      onSelectLine.mockClear();
      const copyButton = view.getByRole("button", { name: "Copy Code" });
      fireEvent.keyDown(copyButton, { key: "Enter" });
      expect(onSelectLine).not.toHaveBeenCalled();

      // Ordinary fenced code blocks still render as commentable raw line rows (line 9).
      expect(view.getByRole("button", { name: "Line 9" })).toBeTruthy();
      expect(view.queryByRole("button", { name: "Line 4" })).toBeNull();
    } finally {
      canvasSpy.mockRestore();
    }
  });
});
