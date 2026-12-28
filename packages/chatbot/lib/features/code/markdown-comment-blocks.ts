import { parseMarkdownIntoBlocks } from "streamdown";
import type { LineRange } from "./pending-comments/types";

export type MarkdownBlockKind = "code" | "table" | "list" | "other";

export interface MarkdownBlock extends LineRange {
  /** Markdown source of the block, exactly as Streamdown segmented it. */
  content: string;
  kind: MarkdownBlockKind;
  /** For code blocks, the range of the code itself with the fences excluded. */
  codeRange: LineRange | null;
  /** The fence's declared language, if any. */
  lang: string | null;
}

const FENCE = /^\s*(?:```|~~~)/;
const HEADING_SOURCE = /^\s*(?:#{1,6}\s+|[^\n]+\n\s*[-=]{2,}\s*$)/;
const FENCE_LANGUAGE = /^\s*(?:```|~~~)\s*([^\s`~]+)/;

/**
 * Source range of a code block's content. Fenced blocks skip the opening fence
 * (and the closing one, which an unterminated block at EOF does not have);
 * indented blocks are code from their first line.
 */
export function codeRange(lineNumber: number, rawLines: string[]): LineRange {
  if (!FENCE.test(rawLines[0] ?? "")) {
    return { start: lineNumber, end: lineNumber + rawLines.length - 1 };
  }
  const isClosed =
    rawLines.length > 1 && FENCE.test(rawLines[rawLines.length - 1] ?? "");
  return {
    start: lineNumber + 1,
    end: lineNumber + rawLines.length - 1 - (isClosed ? 1 : 0),
  };
}

export function classifyBlock(content: string): MarkdownBlockKind {
  if (FENCE.test(content) || /^(?: {4}|\t)/.test(content)) return "code";
  if (/^\s*(?:[-+*]|\d+[.)])\s+/.test(content)) return "list";
  const lines = content.split("\n");
  if (
    lines.length > 1 &&
    lines[0]?.includes("|") &&
    /^\s*\|?\s*:?-{3,}/.test(lines[1] ?? "")
  ) {
    return "table";
  }
  return "other";
}

/**
 * ATX (`## Title`) and Setext (`Title` underlined with `---`) headings, matched
 * against a block's Markdown source.
 */
export function isHeadingSource(content: string): boolean {
  return HEADING_SOURCE.test(content);
}

function fenceLanguage(content: string): string | null {
  return content.match(FENCE_LANGUAGE)?.[1] ?? null;
}

function countNewlines(
  content: string,
  from: number,
  to: number,
): number {
  let count = 0;
  for (let index = from; index < to; index += 1) {
    if (content[index] === "\n") count += 1;
  }
  return count;
}

/**
 * Segments `content` with Streamdown's own parser so indexes match the blocks
 * `<Response>` renders 1:1. Whitespace-only blocks stay as `null` placeholders
 * to preserve that index correspondence; line offsets are advanced in a single
 * pass over `content`.
 */
export function parseMarkdownBlocks(content: string): (MarkdownBlock | null)[] {
  const parsed = parseMarkdownIntoBlocks(content);
  const blocks: (MarkdownBlock | null)[] = [];
  let cursor = 0;
  let lineNumber = 1;

  for (const blockContent of parsed) {
    let startOffset = cursor;
    if (!content.startsWith(blockContent, cursor)) {
      const found = content.indexOf(blockContent, cursor);
      if (found !== -1) startOffset = found;
    }
    if (startOffset > cursor) {
      lineNumber += countNewlines(content, cursor, startOffset);
      cursor = startOffset;
    }

    if (!blockContent.trim()) {
      lineNumber += countNewlines(blockContent, 0, blockContent.length);
      cursor += blockContent.length;
      blocks.push(null);
      continue;
    }

    const rawLines = blockContent.replace(/\n+$/, "").split("\n");
    const kind = classifyBlock(blockContent);
    const start = lineNumber;
    const end = lineNumber + rawLines.length - 1;
    blocks.push({
      content: blockContent,
      start,
      end,
      kind,
      codeRange: kind === "code" ? codeRange(start, rawLines) : null,
      lang: kind === "code" ? fenceLanguage(blockContent) : null,
    });

    lineNumber += countNewlines(blockContent, 0, blockContent.length);
    cursor += blockContent.length;
  }

  return blocks;
}

/** Non-empty blocks only, in source order. */
export function markdownBlocks(content: string): MarkdownBlock[] {
  return parseMarkdownBlocks(content).filter(
    (block): block is MarkdownBlock => block !== null,
  );
}
