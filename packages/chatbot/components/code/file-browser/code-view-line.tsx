"use client";

import { memo } from "react";
import { MessageSquare } from "lucide-react";
import type { ThemedToken } from "shiki";
import {
  COMMENTED_CODE_LINE_CLASSES,
  SELECTED_CODE_LINE_CLASSES,
} from "../comment-styles";
import type { DiffLineKind } from "@/lib/features/code/file-browser/types";
import { cn } from "@/lib/utils/helpers";

export interface CodeViewLineProps {
  oldLineNumber: number | null;
  newLineNumber: number | null;
  tokens: ThemedToken[];
  changeKind: DiffLineKind | "unchanged";
  hasComment: boolean;
  /** True when an open Comment Thread covers this line (spec D8). */
  hasThread?: boolean;
  isSelected: boolean;
  onSelect: (lineNumber: number, anchorEl?: HTMLElement | null) => void;
}

export const CodeViewLine = memo<CodeViewLineProps>(
  ({
    oldLineNumber,
    newLineNumber,
    tokens,
    changeKind,
    hasComment,
    hasThread = false,
    isSelected,
    onSelect,
  }) => {
    const isDiffLine = changeKind !== "unchanged";
    const isCommentable = newLineNumber !== null;
    const lineNumber = newLineNumber ?? oldLineNumber ?? 0;
    const diffGutterClass =
      changeKind === "added"
        ? "bg-emerald-100 dark:bg-emerald-950"
        : changeKind === "deleted"
          ? "bg-red-100 dark:bg-red-950"
          : "bg-(--background)";
    const selectLine = (anchorEl?: HTMLElement | null) => {
      if (newLineNumber !== null) onSelect(newLineNumber, anchorEl);
    };
    const markerFor = (container: HTMLElement): HTMLElement =>
      container.querySelector<HTMLElement>("[data-line-comment-marker]") ??
      container;
    const markerLabel = hasThread
      ? `Open comment thread on line ${lineNumber}`
      : hasComment
        ? `Edit comment on line ${lineNumber}`
        : `Add comment on line ${lineNumber}`;
    const markerTitle = hasThread
      ? "Open thread"
      : hasComment
        ? "Edit comment"
        : "Add comment";

    return (
      <div
        role={isCommentable ? "button" : undefined}
        tabIndex={isCommentable ? 0 : undefined}
        aria-label={`Line ${lineNumber}`}
        aria-disabled={!isCommentable}
        data-commented={hasComment ? "true" : undefined}
        data-has-thread={hasThread ? "true" : undefined}
        data-selected={isSelected ? "true" : undefined}
        onClick={(event) => {
          if (!isCommentable || !hasThread) return;
          selectLine(markerFor(event.currentTarget));
        }}
        onDoubleClick={(event) => {
          if (!isCommentable) return;
          window.getSelection()?.removeAllRanges();
          selectLine(markerFor(event.currentTarget));
        }}
        onKeyDown={(e) => {
          if (!isCommentable || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          selectLine(markerFor(e.currentTarget));
        }}
        className={cn(
          "group flex w-max min-w-full items-stretch font-mono text-xs leading-6 transition-colors",
          changeKind === "added" && "bg-emerald-100 dark:bg-emerald-950",
          changeKind === "deleted" && "bg-red-100 dark:bg-red-950",
          isSelected && SELECTED_CODE_LINE_CLASSES.join(" "),
          hasComment && COMMENTED_CODE_LINE_CLASSES.join(" "),
        )}
      >
        {isDiffLine ? (
          <>
            <span
              className={cn(
                "sticky left-0 z-10 flex w-10 shrink-0 select-none items-center justify-end pr-1 text-zinc-400 dark:text-zinc-500",
                diffGutterClass,
              )}
            >
              {oldLineNumber ?? ""}
            </span>
            {isCommentable ? (
              <button
                type="button"
                data-line-comment-marker="true"
                aria-expanded={isSelected}
                aria-haspopup="dialog"
                aria-label={markerLabel}
                title={markerTitle}
                onClick={(event) => {
                  event.stopPropagation();
                  selectLine(event.currentTarget);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                className={cn(
                  "sticky left-10 z-10 flex w-10 shrink-0 cursor-pointer select-none items-center justify-end pr-1 text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200",
                  diffGutterClass,
                )}
              >
                <MessageSquare
                  size={10}
                  aria-hidden="true"
                  className={cn(
                    "mr-1 transition-opacity",
                    isSelected
                      ? "text-foreground opacity-100"
                      : hasComment
                        ? "text-blue-700 opacity-100 dark:text-blue-300"
                        : "opacity-0 group-hover:opacity-70 focus-visible:opacity-100",
                  )}
                />
                {newLineNumber ?? ""}
              </button>
            ) : (
              <span
                className={cn(
                  "sticky left-10 z-10 flex w-10 shrink-0 select-none items-center justify-end pr-1 text-zinc-400 dark:text-zinc-500",
                  diffGutterClass,
                )}
              >
                {newLineNumber ?? ""}
              </span>
            )}
            <span className="w-5 shrink-0 select-none text-center text-zinc-500">
              {changeKind === "added" ? "+" : changeKind === "deleted" ? "-" : " "}
            </span>
          </>
        ) : (
          <button
            type="button"
            data-line-comment-marker="true"
            aria-expanded={isSelected}
            aria-haspopup="dialog"
            aria-label={markerLabel}
            title={markerTitle}
            onClick={(event) => {
              event.stopPropagation();
              selectLine(event.currentTarget);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              "sticky left-0 flex w-14 shrink-0 cursor-pointer select-none items-center justify-end gap-1 border-l-2 bg-(--background) pr-2 text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200",
              "border-transparent",
            )}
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
            {newLineNumber}
          </button>
        )}
        <span className="whitespace-pre pl-3 pr-4">
          {tokens.length === 0
            ? " "
            : tokens.map((token, idx) => (
                <span key={idx} style={{ color: token.color }}>
                  {token.content}
                </span>
              ))}
        </span>
      </div>
    );
  },
);

CodeViewLine.displayName = "CodeViewLine";
