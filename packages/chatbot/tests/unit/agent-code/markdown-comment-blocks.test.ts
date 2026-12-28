import { describe, expect, it } from "vitest";
import {
  classifyBlock,
  codeRange,
  isHeadingSource,
  markdownBlocks,
  parseMarkdownBlocks,
} from "@/lib/features/code/markdown-comment-blocks";

describe("markdown-comment-blocks", () => {
  it("keeps Streamdown block indexes 1:1 while computing source lines in one pass", () => {
    const content = [
      "# Title",
      "",
      "A paragraph.",
      "",
      "- first",
      "- second",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
    ].join("\n");

    const parsed = parseMarkdownBlocks(content);
    // Whitespace-only Streamdown blocks stay as null placeholders.
    expect(parsed.map((block) => (block ? block.start : null))).toEqual([
      1,
      3,
      null,
      5,
      null,
      8,
    ]);

    const blocks = markdownBlocks(content);
    expect(blocks.map(({ start }) => start)).toEqual([1, 3, 5, 8]);
    expect(blocks.map(({ end }) => end)).toEqual([1, 3, 6, 10]);
    expect(blocks.map(({ kind }) => kind)).toEqual([
      "other",
      "other",
      "list",
      "code",
    ]);
    expect(blocks[3]?.content).toBe("```ts\nconst x = 1;\n```\n");
    expect(blocks[3]?.lang).toBe("ts");
    expect(blocks[3]?.codeRange).toEqual({ start: 9, end: 9 });
  });

  it("classifies ATX and Setext headings as headings", () => {
    const atx = markdownBlocks("# Title\n\n## Section\n")[0];
    const setext = markdownBlocks("Title\n=====\n\nText")[0];

    expect(atx?.kind).toBe("other");
    expect(atx && isHeadingSource(atx.content)).toBe(true);
    expect(setext?.kind).toBe("other");
    expect(setext && isHeadingSource(setext.content)).toBe(true);
    expect(isHeadingSource("Regular paragraph")).toBe(false);
  });

  it("classifies lists, tables and indented code", () => {
    expect(classifyBlock("- alpha\n- beta")).toBe("list");
    expect(classifyBlock("1. alpha\n2) beta")).toBe("list");
    expect(
      classifyBlock("| a | b |\n| --- | --- |\n| 1 | 2 |"),
    ).toBe("table");
    expect(classifyBlock("    indented code")).toBe("code");
    expect(classifyBlock("Plain paragraph")).toBe("other");

    const blocks = markdownBlocks(
      [
        "Intro",
        "",
        "| a | b |",
        "| --- | --- |",
        "| 1 | 2 |",
        "",
        "    indented code",
      ].join("\n"),
    );
    expect(blocks.map(({ start, end, kind }) => ({ start, end, kind }))).toEqual([
      { start: 1, end: 1, kind: "other" },
      { start: 3, end: 5, kind: "table" },
      { start: 7, end: 7, kind: "code" },
    ]);
    expect(blocks[2]?.codeRange).toEqual({ start: 7, end: 7 });
  });

  it("computes code ranges for closed, unclosed and language-tagged fences", () => {
    expect(codeRange(3, ["```ts", "const x = 1;", "```"])).toEqual({
      start: 4,
      end: 4,
    });
    expect(codeRange(3, ["```ts", "const x = 1;"])).toEqual({
      start: 4,
      end: 4,
    });
    expect(codeRange(3, ["~~~", "a", "b", "~~~"])).toEqual({
      start: 4,
      end: 5,
    });

    const unclosed = markdownBlocks("# Title\n\n```ts\nconst x = 1;");
    const fence = unclosed[1];
    expect(fence?.kind).toBe("code");
    expect(fence?.start).toBe(3);
    expect(fence?.end).toBe(4);
    expect(fence?.codeRange).toEqual({ start: 4, end: 4 });
    expect(fence?.lang).toBe("ts");

    const withInfo = markdownBlocks("```ts twoslash\nconst x = 1;\n```")[0];
    expect(withInfo?.lang).toBe("ts");
  });

  it("keeps mermaid fences classified as code with an explicit language", () => {
    const blocks = markdownBlocks(
      "```mermaid\nflowchart LR\n  A --> B\n```\n",
    );

    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("code");
    expect(blocks[0]?.lang).toBe("mermaid");
    expect(blocks[0]?.start).toBe(1);
    expect(blocks[0]?.end).toBe(4);
    expect(blocks[0]?.codeRange).toEqual({ start: 2, end: 3 });
  });
});
