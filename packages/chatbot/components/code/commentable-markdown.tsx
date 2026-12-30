"use client";

import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTheme } from "next-themes";
import { Check, Copy, MessageSquare } from "lucide-react";
import type { ThemedToken } from "shiki";
import { Block } from "streamdown";
import {
  CodingAgentMarkdownAnchor,
  NoteLinkOriginProvider,
} from "./coding-agent-markdown-anchor";
import {
  COMMENTED_CODE_LINE_CLASSES,
  SELECTED_CODE_LINE_CLASSES,
  commentMarkerClass,
  commentRowClass,
  commentableBlockClass,
} from "./comment-styles";
import type { CommentPopupAlign } from "./file-browser/comment-composer";
import { Response } from "@/components/chat/response";
import {
  DARK_THEME,
  LIGHT_THEME,
  tokenize,
} from "@/lib/features/code/file-browser/highlight";
import {
  isHeadingSource,
  parseMarkdownBlocks,
  type MarkdownBlock,
  type MarkdownBlockKind,
} from "@/lib/features/code/markdown-comment-blocks";
import type { LineRange } from "@/lib/features/code/pending-comments/types";
import { cn } from "@/lib/utils/helpers";

const INTERACTIVE = "a, button, input, textarea, select";

/** Shared empty map, so an unhighlighted render keeps a stable identity. */
const NO_TOKENS: Map<number, ThemedToken[]> = new Map();
const NO_SOURCE_LINES: readonly string[] = [];
const NO_LINES: ReadonlySet<number> = new Set();

function plainTokens(text: string): ThemedToken[] {
  return text ? [{ content: text, offset: 0 } as ThemedToken] : [];
}

interface CommentableMarkdownContextValue {
  blocks: readonly (MarkdownBlock | null)[];
  commentedStartLines: ReadonlySet<number>;
  selectedLine: number | null;
  openThreadLines: ReadonlySet<number>;
  expandedThreadLines: ReadonlySet<number>;
  onSelectRange: (
    range: LineRange,
    anchorEl: HTMLElement | null,
    align?: CommentPopupAlign,
  ) => void;
  showCodeLineNumbers: boolean;
  sourceLines: readonly string[];
  codeTokens: ReadonlyMap<number, ThemedToken[]>;
  tokensByLine?: ReadonlyMap<number, ThemedToken[]>;
  renderBlockFooter?: (block: MarkdownBlock) => ReactNode;
}

/**
 * Streamdown memoizes its blocks (and `<Response>` memoizes on children only),
 * so every dynamic value a block needs travels through this context.
 */
const CommentableMarkdownContext =
  createContext<CommentableMarkdownContextValue | null>(null);

interface LineCommentsValue {
  blockStart: number;
  blockKind: MarkdownBlockKind;
  commentedStartLines: ReadonlySet<number>;
  selectedLine: number | null;
  openThreadLines: ReadonlySet<number>;
  expandedThreadLines: ReadonlySet<number>;
  onSelectLine: (line: number, anchorEl?: HTMLElement | null) => void;
}

const LineCommentsContext = createContext<LineCommentsValue | null>(null);

interface MarkdownNodeProps {
  node?: { position?: { start?: { line?: number } } | null } | null;
}

interface MarkdownElementProps extends MarkdownNodeProps {
  className?: string;
  children?: ReactNode;
}

interface LineAnchor {
  line: number;
  className: string;
  props: {
    "data-line-number": number;
    "data-comment-anchor": "true";
    "data-commented"?: "true";
    "data-selected"?: "true";
    "data-thread-open"?: "true";
    tabIndex: number;
    "aria-label": string;
    onClick: (event: MouseEvent<HTMLElement>) => void;
    onDoubleClick: (event: MouseEvent<HTMLElement>) => void;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
}

/** Anchor a rendered list item or table row to its Markdown source line. */
function useLineAnchor(node: MarkdownNodeProps["node"]): LineAnchor | null {
  const comments = useContext(LineCommentsContext);
  const offset = node?.position?.start?.line;
  if (!comments || offset === undefined) return null;

  const line = comments.blockStart + offset - 1;
  const hasComment = comments.commentedStartLines.has(line);
  const isSelected = comments.selectedLine === line;
  const hasOpenThread = comments.openThreadLines.has(line);
  const select = (anchorEl?: HTMLElement | null) =>
    comments.onSelectLine(line, anchorEl);
  const anchorFor = (container: HTMLElement): HTMLElement =>
    container.querySelector<HTMLElement>(
      `[data-comment-marker="${line}"]`,
    ) ?? container;

  return {
    line,
    className: commentRowClass(hasComment, isSelected),
    props: {
      "data-line-number": line,
      "data-comment-anchor": "true",
      "data-commented": hasComment ? "true" : undefined,
      "data-selected": isSelected ? "true" : undefined,
      "data-thread-open": hasOpenThread ? "true" : undefined,
      tabIndex: 0,
      "aria-label": `Comment on line ${line}`,
      onClick: (event) => {
        if (!hasOpenThread) return;
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        event.stopPropagation();
        select(anchorFor(event.currentTarget));
      },
      onDoubleClick: (event) => {
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        // Do not let an enclosing block or nested list item steal the anchor.
        event.stopPropagation();
        window.getSelection()?.removeAllRanges();
        select(anchorFor(event.currentTarget));
      },
      onKeyDown: (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        event.preventDefault();
        event.stopPropagation();
        select(anchorFor(event.currentTarget));
      },
    },
  };
}

const CommentableTableRow: React.FC<
  ComponentPropsWithoutRef<"tr"> & MarkdownNodeProps
> = ({ children, className, node, ...rest }) => {
  const anchor = useLineAnchor(node);
  const base = cn("border-border border-b", className);

  return (
    <tr className={cn(base, anchor?.className)} {...anchor?.props} {...rest}>
      {children}
    </tr>
  );
};

const CommentableListItem: React.FC<
  ComponentPropsWithoutRef<"li"> & MarkdownNodeProps
> = ({ children, className, node, ...rest }) => {
  const comments = useContext(LineCommentsContext);
  const anchor = useLineAnchor(node);
  const base = cn("py-1 [&>p]:inline", className);
  const hasComment =
    comments !== null &&
    anchor !== null &&
    comments.commentedStartLines.has(anchor.line);
  const isSelected =
    comments !== null &&
    anchor !== null &&
    comments.selectedLine === anchor.line;
  const hasOpenThread =
    comments !== null &&
    anchor !== null &&
    comments.openThreadLines.has(anchor.line);
  const threadExpanded =
    comments !== null &&
    anchor !== null &&
    comments.expandedThreadLines.has(anchor.line);
  const markerExpanded = hasOpenThread ? threadExpanded : isSelected;
  // Line 1 of the block already shares the block-level marker button in the
  // right gutter, so only subsequent (or nested) items mount their own bubble.
  const showMarker =
    comments !== null &&
    anchor !== null &&
    anchor.line !== comments.blockStart &&
    (hasComment || isSelected);

  return (
    <li
      className={cn(base, anchor?.className, showMarker && "relative")}
      {...anchor?.props}
      {...rest}
    >
      {children}
      {showMarker && (
        <button
          type="button"
          data-comment-marker={anchor.line}
          aria-expanded={markerExpanded}
          aria-haspopup={hasOpenThread ? undefined : "dialog"}
          aria-label={
            hasOpenThread
              ? `${threadExpanded ? "Collapse" : "Show"} comment thread on line ${anchor.line}`
              : hasComment
                ? `Edit comment on line ${anchor.line}`
                : `Add comment on line ${anchor.line}`
          }
          title={
            hasOpenThread
              ? threadExpanded
                ? "Collapse thread"
                : "Show thread"
              : hasComment
                ? "Edit comment"
                : "Add comment"
          }
          className={cn(
            commentMarkerClass(hasComment, isSelected),
            "-right-[34px] top-0.5",
          )}
          onClick={(event) => {
            event.stopPropagation();
            comments.onSelectLine(anchor.line, event.currentTarget);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <MessageSquare size={13} aria-hidden="true" />
        </button>
      )}
    </li>
  );
};

const HEADING_SCALES = {
  h1: "text-3xl",
  h2: "text-2xl",
  h3: "text-xl",
  h4: "text-lg",
  h5: "text-base",
  h6: "text-sm",
} as const;

type HeadingTag = keyof typeof HEADING_SCALES;

function commentableHeading(tag: HeadingTag): React.FC<MarkdownElementProps> {
  const Heading: React.FC<MarkdownElementProps> = ({
    className,
    node: _node,
    ...rest
  }) =>
    createElement(tag, {
      className: cn("my-0 font-semibold", HEADING_SCALES[tag], className),
      "data-streamdown": `heading-${tag.slice(1)}`,
      ...rest,
    });
  Heading.displayName = `CommentableHeading${tag.toUpperCase()}`;
  return Heading;
}

const COMMENTABLE_BLOCK_ELEMENTS = {
  h1: commentableHeading("h1"),
  h2: commentableHeading("h2"),
  h3: commentableHeading("h3"),
  h4: commentableHeading("h4"),
  h5: commentableHeading("h5"),
  h6: commentableHeading("h6"),
  blockquote: ({ className, node: _node, ...rest }: MarkdownElementProps) =>
    createElement("blockquote", {
      className: cn(
        "my-0 border-muted-foreground/30 border-l-4 pl-4 text-muted-foreground italic",
        className,
      ),
      "data-streamdown": "blockquote",
      ...rest,
    }),
  hr: ({ className, node: _node, ...rest }: MarkdownElementProps) =>
    createElement("hr", {
      className: cn("my-1 border-border", className),
      "data-streamdown": "horizontal-rule",
      ...rest,
    }),
};

const COMMENTABLE_BLOCK_COMPONENTS = {
  tr: CommentableTableRow,
  li: CommentableListItem,
  ...COMMENTABLE_BLOCK_ELEMENTS,
};

const MARKDOWN_COMPONENTS = {
  ...COMMENTABLE_BLOCK_COMPONENTS,
  a: CodingAgentMarkdownAnchor,
};

/**
 * Highlights each fenced block with its own declared language. The whole-file
 * tokens the raw view computes use the Markdown grammar, which leaves fence
 * bodies uncoloured, so code blocks are re-tokenized here.
 */
function useCodeBlockTokens(
  blocks: readonly (MarkdownBlock | null)[],
  sourceLines: readonly string[],
): Map<number, ThemedToken[]> {
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? DARK_THEME : LIGHT_THEME;
  const [tokens, setTokens] = useState(NO_TOKENS);

  useEffect(() => {
    const codeBlocks = blocks.flatMap((block) =>
      block?.codeRange && block.kind === "code" && block.lang !== "mermaid"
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

async function copyText(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard?.writeText
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection-based fallback.
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const copied =
      typeof document.execCommand === "function" &&
      document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

const CommentableCodeBlock: React.FC<{ block: MarkdownBlock }> = ({
  block,
}) => {
  const context = useContext(CommentableMarkdownContext);
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
    },
    [],
  );

  const start = block.codeRange?.start ?? block.start;
  const end = block.codeRange?.end ?? block.end;
  const sourceLines = context?.sourceLines ?? NO_SOURCE_LINES;
  const codeText = useMemo(
    () => sourceLines.slice(start - 1, end).join("\n"),
    [sourceLines, start, end],
  );
  const lineNumbers = useMemo(
    () =>
      Array.from(
        { length: Math.max(end - start + 1, 0) },
        (_, offset) => start + offset,
      ),
    [start, end],
  );

  if (!context) return null;

  const footer = context.renderBlockFooter?.(block);

  const handleCopy = async () => {
    if (await copyText(codeText)) {
      setCopied(true);
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const codeBlock = (
    <div className="-mx-3 overflow-hidden rounded-[7px] border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between border-b border-zinc-200 bg-zinc-50 px-3 py-1 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
        <span className="font-mono">{block.lang ?? "text"}</span>
        <button
          type="button"
          title="Copy Code"
          aria-label="Copy Code"
          onClick={() => void handleCopy()}
          className="cursor-pointer rounded p-1 text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          {copied ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <Copy size={13} aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="overflow-x-auto py-1">
        {lineNumbers.map((lineNumber) => {
          const hasComment = context.commentedStartLines.has(lineNumber);
          const isSelected = context.selectedLine === lineNumber;
          const hasOpenThread = context.openThreadLines.has(lineNumber);
          const threadExpanded = context.expandedThreadLines.has(lineNumber);
          const align: CommentPopupAlign = context.showCodeLineNumbers
            ? "bottom-right"
            : "bottom-left";
          const markerFor = (container: HTMLElement): HTMLElement =>
            container.querySelector<HTMLElement>(
              "[data-line-comment-marker]",
            ) ?? container;
          const select = (anchorEl?: HTMLElement | null) =>
            context.onSelectRange(
              { start: lineNumber, end: lineNumber },
              anchorEl ?? null,
              align,
            );
          const highlighted =
            context.codeTokens.get(lineNumber) ??
            context.tokensByLine?.get(lineNumber);
          const tokens =
            highlighted && highlighted.length > 0
              ? highlighted
              : plainTokens(sourceLines[lineNumber - 1] ?? "");

          return (
            <div
              key={lineNumber}
              data-line-number={lineNumber}
              data-thread-open={hasOpenThread ? "true" : undefined}
              role="button"
              tabIndex={0}
              aria-expanded={hasOpenThread ? threadExpanded : undefined}
              aria-label={
                context.showCodeLineNumbers
                  ? `Line ${lineNumber}`
                  : hasOpenThread
                    ? `${threadExpanded ? "Collapse" : "Show"} comment thread on line ${lineNumber}`
                    : `Comment on line ${lineNumber}`
              }
              data-commented={hasComment ? "true" : undefined}
              data-selected={isSelected ? "true" : undefined}
              onClick={(event) => {
                if (!hasOpenThread) return;
                if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
                event.stopPropagation();
                select(markerFor(event.currentTarget));
              }}
              onDoubleClick={(event) => {
                if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
                window.getSelection()?.removeAllRanges();
                select(markerFor(event.currentTarget));
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
                event.preventDefault();
                event.stopPropagation();
                select(markerFor(event.currentTarget));
              }}
              className={cn(
                "group flex w-max min-w-full items-stretch font-mono text-xs leading-6 transition-colors",
                isSelected && SELECTED_CODE_LINE_CLASSES.join(" "),
                hasComment && COMMENTED_CODE_LINE_CLASSES.join(" "),
              )}
            >
              {context.showCodeLineNumbers && (
                <button
                  type="button"
                  data-line-comment-marker="true"
                  aria-expanded={hasOpenThread ? threadExpanded : isSelected}
                  aria-haspopup={hasOpenThread ? undefined : "dialog"}
                  aria-label={
                    hasOpenThread
                      ? `${threadExpanded ? "Collapse" : "Show"} comment thread on line ${lineNumber}`
                      : hasComment
                        ? `Edit comment on line ${lineNumber}`
                        : `Add comment on line ${lineNumber}`
                  }
                  title={
                    hasOpenThread
                      ? threadExpanded
                        ? "Collapse thread"
                        : "Show thread"
                      : hasComment
                        ? "Edit comment"
                        : "Add comment"
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    select(event.currentTarget);
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  className="flex w-14 shrink-0 cursor-pointer select-none items-center justify-end gap-1 pr-2 text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                >
                  <MessageSquare
                    size={10}
                    aria-hidden="true"
                    className={cn(
                      "transition-opacity",
                      isSelected
                        ? "text-foreground opacity-100"
                        : hasComment
                          ? "text-blue-700 opacity-100 dark:text-blue-300"
                          : "opacity-0 group-hover:opacity-70 focus-visible:opacity-100",
                    )}
                  />
                  {lineNumber}
                </button>
              )}
              <span className="whitespace-pre pl-3 pr-4">
                {tokens.length === 0
                  ? "\u00a0"
                  : tokens.map((token, index) => (
                      <span key={index} style={{ color: token.color }}>
                        {token.content}
                      </span>
                    ))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
      {codeBlock}
      {footer}
    </>
  );
};

type StreamdownBlockProps = ComponentProps<typeof Block>;

/** A Streamdown block with comment anchors; its Markdown renderer stays intact. */
const CommentableBlock: React.FC<StreamdownBlockProps> = (props) => {
  const context = useContext(CommentableMarkdownContext);
  const block = context?.blocks[props.index];

  if (!context || !block || block.content !== props.content) {
    return <Block {...props} />;
  }

  const ordinaryCode =
    block.kind === "code" &&
    block.codeRange !== null &&
    block.lang !== "mermaid";

  if (ordinaryCode) return <CommentableCodeBlock block={block} />;

  const isHeading =
    block.kind === "other" && isHeadingSource(block.content);
  // Whitespace-only blocks occupy indexes too, so "first" means the first
  // block that actually renders: the message opens flush with its heading.
  const isLeading =
    props.index === 0 ||
    context.blocks.slice(0, props.index).every((candidate) => candidate === null);
  const hasComment = context.commentedStartLines.has(block.start);
  const isSelected = context.selectedLine === block.start;
  const hasOpenThread = context.openThreadLines.has(block.start);
  const threadExpanded = context.expandedThreadLines.has(block.start);
  const markerExpanded = hasOpenThread ? threadExpanded : isSelected;

  const markerForBlock = (container: HTMLElement): HTMLElement =>
    container.querySelector<HTMLElement>(
      `[data-comment-marker="${block.start}"]`,
    ) ?? container;

  const selectBlock = (
    anchorEl: HTMLElement | null,
    align: CommentPopupAlign = "bottom-left",
  ) =>
    context.onSelectRange(
      { start: block.start, end: block.end },
      anchorEl,
      align,
    );

  const lineContext: LineCommentsValue = {
    blockStart: block.start,
    blockKind: block.kind,
    commentedStartLines: context.commentedStartLines,
    selectedLine: context.selectedLine,
    openThreadLines: context.openThreadLines,
    expandedThreadLines: context.expandedThreadLines,
    onSelectLine: (line, anchorEl) =>
      context.onSelectRange(
        { start: line, end: line },
        anchorEl ?? null,
        "bottom-left",
      ),
  };
  const footer = context.renderBlockFooter?.(block);

  return (
    <>
      <div
        data-comment-block={block.start}
        data-response-comment-block={block.start}
        data-line-number={block.start}
        data-thread-open={hasOpenThread ? "true" : undefined}
        role="button"
        tabIndex={0}
        aria-expanded={hasOpenThread ? threadExpanded : undefined}
        aria-label={`Comment on Markdown block starting at line ${block.start}`}
        data-comment-anchor="true"
        data-commented={hasComment ? "true" : undefined}
        data-selected={isSelected ? "true" : undefined}
        className={cn(
          commentableBlockClass(hasComment, isSelected),
          isHeading && !isLeading && "mt-3.5",
        )}
        onClick={(event) => {
          if (!hasOpenThread) return;
          if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
          event.stopPropagation();
          selectBlock(markerForBlock(event.currentTarget));
        }}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
          window.getSelection()?.removeAllRanges();
          selectBlock(markerForBlock(event.currentTarget));
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
          event.preventDefault();
          selectBlock(markerForBlock(event.currentTarget));
        }}
      >
        <button
          type="button"
          data-comment-marker={block.start}
          aria-expanded={markerExpanded}
          aria-haspopup={hasOpenThread ? undefined : "dialog"}
          className={commentMarkerClass(hasComment, isSelected)}
          aria-label={
            hasOpenThread
              ? `${threadExpanded ? "Collapse" : "Show"} comment thread on block starting at line ${block.start}`
              : hasComment
                ? `Edit comment on block starting at line ${block.start}`
                : `Add comment on block starting at line ${block.start}`
          }
          title={
            hasOpenThread
              ? threadExpanded
                ? "Collapse thread"
                : "Show thread"
              : hasComment
                ? "Edit comment"
                : "Add comment"
          }
          onClick={(event) => {
            event.stopPropagation();
            selectBlock(event.currentTarget);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <MessageSquare size={13} aria-hidden="true" />
        </button>
        <LineCommentsContext.Provider value={lineContext}>
          <Block {...props} />
        </LineCommentsContext.Provider>
      </div>
      {footer}
    </>
  );
};

export interface CommentableMarkdownProps {
  content: string;
  commentedStartLines: ReadonlySet<number>;
  selectedLine: number | null;
  onSelectRange: (
    range: LineRange,
    anchorEl: HTMLElement | null,
    align?: CommentPopupAlign,
  ) => void;
  /** Lines covered by an open Comment Thread anchored to this content. */
  openThreadLines?: ReadonlySet<number>;
  /** Open-thread lines whose inline thread is currently expanded. */
  expandedThreadLines?: ReadonlySet<number>;
  /** Renders an inline thread panel right below the block it anchors to. */
  renderBlockFooter?: (block: MarkdownBlock) => ReactNode;
  showCodeLineNumbers?: boolean;
  noteLinkBasePath?: string;
  tokensByLine?: Map<number, ThemedToken[]>;
  className?: string;
}

export const CommentableMarkdown: React.FC<CommentableMarkdownProps> = ({
  content,
  commentedStartLines,
  selectedLine,
  onSelectRange,
  openThreadLines = NO_LINES,
  expandedThreadLines = NO_LINES,
  renderBlockFooter,
  showCodeLineNumbers = true,
  noteLinkBasePath,
  tokensByLine,
  className,
}) => {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  const sourceLines = useMemo(() => content.split("\n"), [content]);
  const codeTokens = useCodeBlockTokens(blocks, sourceLines);
  const effectiveCommentedStartLines = useMemo(() => {
    if (openThreadLines.size === 0) return commentedStartLines;
    const merged = new Set(commentedStartLines);
    for (const line of openThreadLines) merged.add(line);
    return merged;
  }, [commentedStartLines, openThreadLines]);
  const contextValue = useMemo<CommentableMarkdownContextValue>(
    () => ({
      blocks,
      commentedStartLines: effectiveCommentedStartLines,
      selectedLine,
      openThreadLines,
      expandedThreadLines,
      onSelectRange,
      showCodeLineNumbers,
      sourceLines,
      codeTokens,
      tokensByLine,
      renderBlockFooter,
    }),
    [
      blocks,
      effectiveCommentedStartLines,
      selectedLine,
      openThreadLines,
      expandedThreadLines,
      onSelectRange,
      showCodeLineNumbers,
      sourceLines,
      codeTokens,
      tokensByLine,
      renderBlockFooter,
    ],
  );

  return (
    <NoteLinkOriginProvider path={noteLinkBasePath ?? ""}>
      <CommentableMarkdownContext.Provider value={contextValue}>
        <div
          data-testid="commentable-markdown"
          className={cn("w-full", className)}
        >
          <Response
            className="h-auto space-y-1"
            components={MARKDOWN_COMPONENTS}
            BlockComponent={CommentableBlock}
            parseIncompleteMarkdown={false}
          >
            {content}
          </Response>
        </div>
      </CommentableMarkdownContext.Provider>
    </NoteLinkOriginProvider>
  );
};
