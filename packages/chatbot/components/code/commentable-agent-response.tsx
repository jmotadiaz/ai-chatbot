"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { MessageSquare } from "lucide-react";
import { Block, parseMarkdownIntoBlocks } from "streamdown";
import { CodingAgentMarkdownAnchor } from "./coding-agent-markdown-anchor";
import {
  COMMENTABLE_BLOCK_COMPONENTS,
  INTERACTIVE,
  LineCommentsContext,
  isHeadingSource,
  type MarkdownBlockKind,
} from "./line-comments";
import {
  CommentComposer,
  type CommentPopupAlign,
} from "./file-browser/comment-composer";
import { useFileBrowser } from "./file-browser/file-browser-provider";
import {
  COMMENTED_CODE_LINE_CLASSES,
  SELECTED_CODE_LINE_CLASSES,
  commentMarkerClass,
  commentableBlockClass,
} from "./comment-styles";
import type {
  LineRange,
  ResponsePendingComment,
} from "./file-browser/types";
import { cn } from "@/lib/utils/helpers";
import { Response } from "@/components/chat/response";

const FENCE = /^\s*(?:```|~~~)/;
const CODE_LINE_SELECTOR =
  'pre[data-streamdown="code-block-body"] > code > span';

interface ResponseBlock extends LineRange {
  content: string;
  lineNumber: number;
  kind: MarkdownBlockKind;
  codeRange: LineRange | null;
  lang: string | null;
}

interface SelectedAnchor extends LineRange {
  anchorEl: HTMLElement | null;
  align: CommentPopupAlign;
}

interface ResponseCommentsContextValue {
  blocks: (ResponseBlock | null)[];
  commentsByLine: Map<number, ResponsePendingComment>;
  selectedLine: number | null;
  onSelectLine: (
    line: number,
    anchorEl?: HTMLElement | null,
    align?: CommentPopupAlign,
  ) => void;
  onSelectBlock: (
    range: LineRange,
    anchorEl?: HTMLElement | null,
    align?: CommentPopupAlign,
  ) => void;
}

const ResponseCommentsContext =
  createContext<ResponseCommentsContextValue | null>(null);

function newlines(content: string): number {
  let count = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === "\n") count += 1;
  }
  return count;
}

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

function classifyBlock(content: string): MarkdownBlockKind {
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

/** Match Streamdown's own blocks 1-to-1 to prevent index drift. */
function responseBlocks(content: string): (ResponseBlock | null)[] {
  let searchFrom = 0;
  let lineNumber = 1;

  return parseMarkdownIntoBlocks(content).map((blockContent) => {
    const foundAt = content.indexOf(blockContent, searchFrom);
    const start = foundAt === -1 ? searchFrom : foundAt;
    lineNumber += newlines(content.slice(searchFrom, start));

    if (!blockContent.trim()) {
      lineNumber += newlines(blockContent);
      searchFrom = start + blockContent.length;
      return null;
    }

    const rawLines = blockContent.replace(/\n+$/, "").split("\n");
    const kind = classifyBlock(blockContent);
    const block: ResponseBlock = {
      content: blockContent,
      lineNumber,
      start: lineNumber,
      end: lineNumber + rawLines.length - 1,
      kind,
      codeRange: kind === "code" ? codeRange(lineNumber, rawLines) : null,
      lang:
        kind === "code"
          ? (blockContent.match(/^\s*(?:```|~~~)\s*([^\s`~]+)/)?.[1] ?? null)
          : null,
    };
    lineNumber += newlines(blockContent);
    searchFrom = start + blockContent.length;
    return block;
  });
}

type StreamdownBlockProps = ComponentProps<typeof Block>;

function selectCodeLine(
  event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>,
): { lineNumber: number; anchorEl: HTMLElement } | null {
  const target = event.target as HTMLElement;
  if (target.closest(INTERACTIVE)) return null;
  const line = target.closest<HTMLElement>("[data-response-line]");
  if (!line) return null;
  const lineNumber = Number(line.dataset.responseLine);
  return Number.isInteger(lineNumber) ? { lineNumber, anchorEl: line } : null;
}

const RESPONSE_COMPONENTS = {
  ...COMMENTABLE_BLOCK_COMPONENTS,
  a: CodingAgentMarkdownAnchor,
};

/** A Streamdown block with comment anchors; its Markdown renderer stays intact. */
const CommentableBlock: React.FC<StreamdownBlockProps> = (props) => {
  const comments = useContext(ResponseCommentsContext);
  const block = comments?.blocks[props.index];

  if (!comments || !block) return <Block {...props} />;

  const ordinaryCode = block.kind === "code" && block.lang !== "mermaid";
  const isHeading = block.kind === "other" && isHeadingSource(block.content);
  // Whitespace-only blocks occupy indexes too, so "first" means the first
  // block that actually renders: the message opens flush with its heading.
  const isLeading =
    props.index === 0 ||
    comments.blocks.slice(0, props.index).every((b) => b === null);
  const hasComment = comments.commentsByLine.has(block.lineNumber);
  const isSelected = comments.selectedLine === block.lineNumber;
  const lineContext = {
    blockLine: block.lineNumber,
    blockKind: block.kind,
    commentsByLine: comments.commentsByLine,
    selectedLine: comments.selectedLine,
    onSelectLine: comments.onSelectLine,
  };

  const renderedBlock = (
    <LineCommentsContext.Provider value={lineContext}>
      <Block {...props} />
    </LineCommentsContext.Provider>
  );

  if (ordinaryCode) return renderedBlock;

  const markerForBlock = (container: HTMLElement) =>
    container.querySelector<HTMLElement>(
      `[data-comment-marker="${block.lineNumber}"]`,
    ) ?? container;

  return (
    <div
      data-response-comment-block={block.lineNumber}
      role="button"
      tabIndex={0}
      aria-label={`Comment on Markdown block starting at line ${block.lineNumber}`}
      data-comment-anchor="true"
      data-commented={hasComment ? "true" : undefined}
      data-selected={isSelected ? "true" : undefined}
      className={cn(
        commentableBlockClass(hasComment, isSelected),
        isHeading && !isLeading && "mt-3.5",
      )}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
        window.getSelection()?.removeAllRanges();
        comments.onSelectBlock(
          { start: block.start, end: block.end },
          markerForBlock(event.currentTarget),
          "bottom-left",
        );
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        comments.onSelectBlock(
          { start: block.start, end: block.end },
          markerForBlock(event.currentTarget),
          "bottom-left",
        );
      }}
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
          comments.onSelectBlock(
            { start: block.start, end: block.end },
            event.currentTarget,
            "bottom-left",
          );
        }}
      >
        <MessageSquare size={13} aria-hidden="true" />
      </button>
      {renderedBlock}
    </div>
  );
};

export interface CommentableAgentResponseProps {
  children: string;
  messageId: string;
  turnNumber: number;
  comments: ResponsePendingComment[];
}

export const CommentableAgentResponse: React.FC<
  CommentableAgentResponseProps
> = ({ children, messageId, turnNumber, comments }) => {
  const { actions } = useFileBrowser();
  const rootRef = useRef<HTMLDivElement>(null);
  const [selectedAnchor, setSelectedAnchor] = useState<SelectedAnchor | null>(
    null,
  );
  const blocks = useMemo(() => responseBlocks(children), [children]);
  const sourceLines = useMemo(() => children.split("\n"), [children]);
  const commentsByLine = useMemo(() => {
    const map = new Map<number, ResponsePendingComment>();
    for (const comment of comments) map.set(comment.startLine, comment);
    return map;
  }, [comments]);
  const selectedLine = selectedAnchor?.start ?? null;
  const existingComment =
    selectedLine !== null ? commentsByLine.get(selectedLine) : undefined;

  const onSelectLine = useCallback(
    (
      line: number,
      anchorEl?: HTMLElement | null,
      align: CommentPopupAlign = "bottom-left",
    ) => {
      setSelectedAnchor((current) =>
        current?.start === line
          ? null
          : { start: line, end: line, anchorEl: anchorEl ?? null, align },
      );
    },
    [],
  );
  const onSelectBlock = useCallback(
    (
      range: LineRange,
      anchorEl?: HTMLElement | null,
      align: CommentPopupAlign = "bottom-left",
    ) => {
      setSelectedAnchor((current) =>
        current?.start === range.start
          ? null
          : { ...range, anchorEl: anchorEl ?? null, align },
      );
    },
    [],
  );

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const decorate = () => {
      const codeBlocks = Array.from(
        root.querySelectorAll<HTMLElement>('[data-streamdown="code-block"]'),
      ).filter((codeBlock) => codeBlock.dataset.language !== "mermaid");
      const sourceBlocks = blocks.flatMap((block) =>
        block && block.kind === "code" && block.lang !== "mermaid"
          ? [block]
          : [],
      );

      codeBlocks.forEach((codeBlock, index) => {
        const block = sourceBlocks[index];
        if (!block?.codeRange) return;
        codeBlock.dataset.responseCodeBlock = String(block.lineNumber);
        const lines = codeBlock.querySelectorAll<HTMLElement>(CODE_LINE_SELECTOR);
        lines.forEach((line, lineIndex) => {
          const lineNumber = block.codeRange!.start + lineIndex;
          line.dataset.responseLine = String(lineNumber);
          line.setAttribute("role", "button");
          line.setAttribute("tabIndex", "0");
          line.setAttribute("aria-label", `Comment on line ${lineNumber}`);
          line.dataset.commented = commentsByLine.has(lineNumber)
            ? "true"
            : "false";
          line.dataset.selected =
            selectedLine === lineNumber ? "true" : "false";
          line.classList.add("transition-colors");
          for (const className of COMMENTED_CODE_LINE_CLASSES) {
            line.classList.toggle(
              className,
              commentsByLine.has(lineNumber),
            );
          }
          for (const className of SELECTED_CODE_LINE_CLASSES) {
            line.classList.toggle(className, selectedLine === lineNumber);
          }
        });
      });
    };

    decorate();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(decorate);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [blocks, commentsByLine, selectedLine]);

  const saveComment = (text: string) => {
    if (!selectedAnchor) return;
    actions.upsertComment({
      id: existingComment?.id ?? crypto.randomUUID(),
      kind: "response",
      messageId,
      turnNumber,
      startLine: selectedAnchor.start,
      endLine: selectedAnchor.end,
      lineText: sourceLines
        .slice(selectedAnchor.start - 1, selectedAnchor.end)
        .join("\n"),
      text,
      createdAt: existingComment?.createdAt ?? Date.now(),
    });
    setSelectedAnchor(null);
  };

  const renderComposer = () => {
    if (!selectedAnchor) return null;
    const comment = commentsByLine.get(selectedAnchor.start);
    return (
      <CommentComposer
        key={`${selectedAnchor.start}-${selectedAnchor.end}`}
        lineNumber={selectedAnchor.start}
        endLine={selectedAnchor.end}
        existing={comment}
        contextLabel={`Agent response · Turn ${turnNumber}`}
        sourceText={
          comment?.lineText ??
          sourceLines
            .slice(selectedAnchor.start - 1, selectedAnchor.end)
            .join("\n")
        }
        anchorEl={selectedAnchor.anchorEl}
        align={selectedAnchor.align}
        onSave={saveComment}
        onRemove={() => {
          if (comment) actions.removeComment(comment.id);
          setSelectedAnchor(null);
        }}
        onCancel={() => setSelectedAnchor(null)}
      />
    );
  };

  return (
    <ResponseCommentsContext.Provider
      value={{
        blocks,
        commentsByLine,
        selectedLine,
        onSelectLine,
        onSelectBlock,
      }}
    >
      <div
        ref={rootRef}
        onDoubleClick={(event) => {
          const hit = selectCodeLine(event);
          if (hit !== null) {
            window.getSelection()?.removeAllRanges();
            onSelectLine(hit.lineNumber, hit.anchorEl, "bottom-left");
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          const hit = selectCodeLine(event);
          if (hit === null) return;
          event.preventDefault();
          onSelectLine(hit.lineNumber, hit.anchorEl, "bottom-left");
        }}
      >
        <Response
          className="h-auto space-y-1 [&_[data-streamdown=code-block]]:my-2.5"
          components={RESPONSE_COMPONENTS}
          BlockComponent={CommentableBlock}
          parseIncompleteMarkdown={false}
        >
          {children}
        </Response>
        {renderComposer()}
      </div>
    </ResponseCommentsContext.Provider>
  );
};
