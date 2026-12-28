"use client";

import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { useTheme } from "next-themes";
import { MessageSquare } from "lucide-react";
import { marked } from "marked";
import type { ThemedToken } from "shiki";
import {
  CodingAgentMarkdownAnchor,
  NoteLinkOriginProvider,
} from "../coding-agent-markdown-anchor";
import {
  COMMENTABLE_BLOCK_COMPONENTS,
  INTERACTIVE,
  LineCommentsContext,
  isHeadingSource,
  type MarkdownBlockKind,
} from "../line-comments";
import {
  commentMarkerClass,
  commentableBlockClass,
} from "../comment-styles";
import { CodeViewLine } from "./code-view-line";
import type { CommentPopupAlign } from "./comment-composer";
import type { LineRange } from "./types";
import { cn } from "@/lib/utils/helpers";
import { Response } from "@/components/chat/response";
import {
  DARK_THEME,
  LIGHT_THEME,
  tokenize,
} from "@/lib/features/code/file-browser/highlight";

const FENCE = /^\s*(?:```|~~~)/;

/** Shared empty map, so an unhighlighted render keeps a stable identity. */
const NO_TOKENS: Map<number, ThemedToken[]> = new Map();

export type { MarkdownBlockKind } from "../line-comments";

interface MarkdownBlock {
  content: string;
  /** First source line of the block, 1-indexed. */
  lineNumber: number;
  /** Last source line of the block, 1-indexed and inclusive. */
  endLine: number;
  kind: MarkdownBlockKind;
  /** For code blocks, the range of the code itself with the fences excluded. */
  codeRange: LineRange | null;
  /** The fence's declared language, if any. */
  lang: string | null;
}

/**
 * Source range of a code block's content. Fenced blocks skip the opening fence
 * (and the closing one, which an unterminated block at EOF does not have);
 * indented blocks are code from their first line.
 */
function codeRange(lineNumber: number, rawLines: string[]): LineRange {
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

export function markdownBlocks(content: string): MarkdownBlock[] {
  const tokens = marked.lexer(content);
  let searchFrom = 0;

  return tokens.flatMap((token) => {
    if (!token.raw.trim()) return [];

    const tokenStart = content.indexOf(token.raw, searchFrom);
    const start = tokenStart === -1 ? searchFrom : tokenStart;
    const lineNumber = content.slice(0, start).split("\n").length;
    searchFrom = start + token.raw.length;

    const rawLines = token.raw.replace(/\n+$/, "").split("\n");
    const kind: MarkdownBlockKind =
      token.type === "code"
        ? "code"
        : token.type === "table"
          ? "table"
          : token.type === "list"
            ? "list"
            : "other";

    return [
      {
        content: token.raw,
        lineNumber,
        endLine: lineNumber + rawLines.length - 1,
        kind,
        codeRange: kind === "code" ? codeRange(lineNumber, rawLines) : null,
        // An info string can carry more than the language ("ts twoslash"),
        // and Shiki only understands the language itself.
        lang:
          token.type === "code"
            ? (token.lang?.trim().split(/\s+/)[0] ?? null) || null
            : null,
      },
    ];
  });
}

/**
 * Highlights each fenced block with its own declared language. The whole-file
 * tokens the raw view computes use the Markdown grammar, which leaves fence
 * bodies uncoloured, so code blocks are re-tokenized here.
 */
function useCodeBlockTokens(
  blocks: MarkdownBlock[],
  sourceLines: string[],
): Map<number, ThemedToken[]> {
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? DARK_THEME : LIGHT_THEME;
  const [tokens, setTokens] = useState(NO_TOKENS);

  useEffect(() => {
    const codeBlocks = blocks.flatMap((block) =>
      block.codeRange && block.lang !== "mermaid"
        ? [{ range: block.codeRange, lang: block.lang }]
        : [],
    );
    if (codeBlocks.length === 0) {
      setTokens(NO_TOKENS);
      return;
    }

    let cancelled = false;
    Promise.all(
      codeBlocks.map(async ({ range, lang }) => {
        const code = sourceLines.slice(range.start - 1, range.end).join("\n");
        const lines = await tokenize(code, lang ?? "plaintext", theme);
        return lines.map((lineTokens, offset): [number, ThemedToken[]] => [
          range.start + offset,
          lineTokens,
        ]);
      }),
    )
      .then((results) => {
        if (!cancelled) setTokens(new Map(results.flat()));
      })
      .catch(() => {
        // Highlighting is decorative: the plain source lines still render.
      });

    return () => {
      cancelled = true;
    };
  }, [blocks, sourceLines, theme]);

  return tokens;
}



const MARKDOWN_COMPONENTS = {
  ...COMMENTABLE_BLOCK_COMPONENTS,
  a: CodingAgentMarkdownAnchor,
};

export interface MarkdownPreviewProps {
  content: string;
  commentsByLine: ReadonlyMap<number, unknown>;
  selectedLine: number | null;
  onSelectLine: (
    line: number,
    anchorEl?: HTMLElement | null,
    align?: CommentPopupAlign,
  ) => void;
  /** Shiki tokens per source line, so code blocks match the raw view. */
  tokensByLine?: Map<number, ThemedToken[]>;
  /**
   * Project-relative path of the file being previewed, which Note Links
   * resolve against. Absent renders (e.g. chat messages) keep plain
   * external-link behaviour.
   */
  containerPath?: string | null;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({
  content,
  commentsByLine,
  selectedLine,
  onSelectLine,
  tokensByLine,
  containerPath,
}) => {
  const blocks = useMemo(() => markdownBlocks(content), [content]);
  const sourceLines = useMemo(() => content.split("\n"), [content]);
  const codeTokens = useCodeBlockTokens(blocks, sourceLines);

  // Per-fence highlighting when it has resolved, the raw view's whole-file
  // tokens until then, and the plain source line if neither is available.
  const tokensFor = (line: number): ThemedToken[] => {
    const highlighted = codeTokens.get(line) ?? tokensByLine?.get(line);
    if (highlighted && highlighted.length > 0) return highlighted;
    const text = sourceLines[line - 1] ?? "";
    return text ? [{ content: text, offset: 0 } as ThemedToken] : [];
  };

  const markerForBlock = (container: HTMLElement, lineNumber: number) =>
    container.querySelector<HTMLElement>(`[data-comment-marker="${lineNumber}"]`) ??
    container;

  const handleKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    lineNumber: number,
  ) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
    event.preventDefault();
    onSelectLine(
      lineNumber,
      markerForBlock(event.currentTarget, lineNumber),
      "bottom-left",
    );
  };

  return (
    <NoteLinkOriginProvider path={containerPath ?? ""}>
      <div
        data-testid="markdown-preview"
        className="mx-auto w-full max-w-4xl space-y-3 px-6 py-5"
      >
        {blocks.map((block, index) => {
          const key = `${block.lineNumber}-${index}`;

          // Code blocks reuse the raw view's line rows, so a fenced block reads
          // and comments exactly like the same lines do in the raw view.
          // Mermaid fences fall through to Response so Pele renders them as diagrams.
          if (
            block.kind === "code" &&
            block.codeRange &&
            block.lang !== "mermaid"
          ) {
            const { start, end } = block.codeRange;
            const lineNumbers = Array.from(
              { length: Math.max(end - start + 1, 0) },
              (_, offset) => start + offset,
            );

            return (
              <div
                key={key}
                data-line-number={block.lineNumber}
                className="-mx-3 overflow-x-auto rounded-[7px] border border-zinc-200 py-1 dark:border-zinc-800"
              >
                {lineNumbers.map((line) => (
                  <div key={line} data-line-number={line}>
                    <CodeViewLine
                      oldLineNumber={null}
                      newLineNumber={line}
                      tokens={tokensFor(line)}
                      changeKind="unchanged"
                      hasComment={commentsByLine.has(line)}
                      isSelected={selectedLine === line}
                      onSelect={(selected, anchorEl) =>
                        onSelectLine(selected, anchorEl, "bottom-right")
                      }
                    />
                  </div>
                ))}
              </div>
            );
          }

          const hasComment = commentsByLine.has(block.lineNumber);
          const isSelected = selectedLine === block.lineNumber;
          const isHeading =
            block.kind === "other" && isHeadingSource(block.content);

          return (
            <div
              key={key}
              data-line-number={block.lineNumber}
              role="button"
              tabIndex={0}
              aria-label={`Comment on Markdown block starting at line ${block.lineNumber}`}
              data-comment-anchor="true"
              data-commented={hasComment ? "true" : undefined}
              data-selected={isSelected ? "true" : undefined}
              className={cn(
                commentableBlockClass(hasComment, isSelected),
                isHeading && index > 0 && "mt-3.5",
              )}
              onDoubleClick={(event) => {
                if (
                  (event.target as HTMLElement).closest(
                    "a, button, input, textarea, select",
                  )
                ) {
                  return;
                }
                window.getSelection()?.removeAllRanges();
                onSelectLine(
                  block.lineNumber,
                  markerForBlock(event.currentTarget, block.lineNumber),
                  "bottom-left",
                );
              }}
              onKeyDown={(event) => handleKeyDown(event, block.lineNumber)}
            >
              <button
                type="button"
                data-comment-marker={block.lineNumber}
                aria-expanded={isSelected}
                aria-haspopup="dialog"
                className={commentMarkerClass(hasComment, isSelected)}
                aria-label={
                  hasComment
                    ? `Edit comment on block starting at line ${block.lineNumber}`
                    : `Add comment on block starting at line ${block.lineNumber}`
                }
                title={hasComment ? "Edit comment" : "Add comment"}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectLine(
                    block.lineNumber,
                    event.currentTarget,
                    "bottom-left",
                  );
                }}
              >
                <MessageSquare size={13} aria-hidden="true" />
              </button>
              <LineCommentsContext.Provider
                value={{
                  blockLine: block.lineNumber,
                  blockKind: block.kind,
                  commentsByLine,
                  selectedLine,
                  onSelectLine: (line, anchorEl) =>
                    onSelectLine(line, anchorEl, "bottom-left"),
                }}
              >
                <Response
                  className="h-auto [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
                  components={MARKDOWN_COMPONENTS}
                >
                  {block.content}
                </Response>
              </LineCommentsContext.Provider>
            </div>
          );
        })}
      </div>
    </NoteLinkOriginProvider>
  );
};
