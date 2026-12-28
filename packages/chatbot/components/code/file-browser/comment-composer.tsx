"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { MessageSquare, Trash2, X } from "lucide-react";
import type { PendingComment } from "@/lib/features/code/pending-comments/types";
import { Button } from "@/components/ui/button";
import { useKeyboardInset } from "@/components/ui/dropdown";
import { Textarea as TextareaUI } from "@/components/ui/textarea";
import { cn } from "@/lib/utils/helpers";

export type CommentPopupAlign = "bottom-left" | "bottom-right";

const DESKTOP_BREAKPOINT = 1024;
const POPUP_WIDTH = 360;
const POPUP_GAP = 8;
const VIEWPORT_PADDING = 8;

export interface PopupCoords {
  top: number;
  left: number;
  width: number;
}

/**
 * Pure desktop positioning math for a popover hanging off a comment trigger.
 * `bottom-left` aligns the popup's right edge with the icon's right edge so it
 * extends down and to the left (matching `Dropdown.Popup`'s naming).
 * `bottom-right` aligns left edges, used for left-gutter code view icons.
 */
export function computeCommentPopupPosition({
  anchorRect,
  popupHeight,
  viewportWidth,
  viewportHeight,
  align = "bottom-left",
  preferredWidth = POPUP_WIDTH,
}: {
  anchorRect: Pick<DOMRect, "top" | "bottom" | "left" | "right">;
  popupHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  align?: CommentPopupAlign;
  preferredWidth?: number;
}): PopupCoords {
  const width = Math.min(preferredWidth, Math.max(240, viewportWidth - VIEWPORT_PADDING * 2));
  const rawLeft = align === "bottom-left" ? anchorRect.right - width : anchorRect.left;
  const maxLeft = Math.max(VIEWPORT_PADDING, viewportWidth - width - VIEWPORT_PADDING);
  const left = Math.min(Math.max(VIEWPORT_PADDING, rawLeft), maxLeft);

  let top = anchorRect.bottom + POPUP_GAP;
  if (popupHeight > 0 && top + popupHeight > viewportHeight - VIEWPORT_PADDING) {
    const aboveTop = anchorRect.top - popupHeight - POPUP_GAP;
    if (aboveTop >= VIEWPORT_PADDING) {
      top = aboveTop;
    } else {
      top = Math.max(VIEWPORT_PADDING, viewportHeight - popupHeight - VIEWPORT_PADDING);
    }
  }

  return { top, left, width };
}

export interface CommentComposerProps {
  lineNumber: number;
  endLine?: number;
  existing?: PendingComment;
  /** Where the comment lives, e.g. "Markdown preview". */
  contextLabel?: string;
  /** Source line(s) the comment is anchored to. */
  sourceText?: string;
  /** Trigger element (typically the speech bubble icon) the desktop popover hangs from. */
  anchorEl?: HTMLElement | null;
  /** Horizontal alignment on desktop; defaults to `bottom-left`. */
  align?: CommentPopupAlign;
  onSave: (text: string) => void;
  onRemove: () => void;
  onCancel: () => void;
}

function readIsDesktop(): boolean {
  return typeof window !== "undefined" ? window.innerWidth >= DESKTOP_BREAKPOINT : true;
}

export const CommentComposer: React.FC<CommentComposerProps> = ({
  lineNumber,
  endLine = lineNumber,
  existing,
  contextLabel,
  sourceText,
  anchorEl = null,
  align = "bottom-left",
  onSave,
  onRemove,
  onCancel,
}) => {
  const [text, setText] = useState(existing?.text ?? "");
  const [isDesktop, setIsDesktop] = useState<boolean>(readIsDesktop);
  const [coords, setCoords] = useState<PopupCoords | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hasAutoFocusedRef = useRef(false);
  const keyboardInset = useKeyboardInset(true);

  const range =
    lineNumber === endLine
      ? `line ${lineNumber}`
      : `lines ${lineNumber}–${endLine}`;
  const rangeCode =
    lineNumber === endLine ? `L${lineNumber}` : `L${lineNumber}–${endLine}`;
  const title = existing ? "Edit comment" : "New comment";
  const trimmed = text.trim();

  useEffect(() => {
    if (hasAutoFocusedRef.current) return;
    if (isDesktop && !coords) return;
    hasAutoFocusedRef.current = true;
    textareaRef.current?.focus({ preventScroll: true });
  }, [isDesktop, coords]);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel]);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const desktop = readIsDesktop();
      setIsDesktop(desktop);
      if (!desktop) {
        setCoords(null);
        return;
      }
      const popupHeight = popupRef.current?.getBoundingClientRect().height ?? 0;
      const resolvedAnchor =
        anchorEl && anchorEl.isConnected
          ? (anchorEl.querySelector<HTMLElement>(
              `[data-comment-marker="${lineNumber}"]`,
            ) ?? anchorEl)
          : null;
      const anchorRect = resolvedAnchor
        ? resolvedAnchor.getBoundingClientRect()
        : {
            top: window.innerHeight / 2,
            bottom: window.innerHeight / 2,
            left: window.innerWidth / 2,
            right: window.innerWidth / 2,
          };
      setCoords(
        computeCommentPopupPosition({
          anchorRect,
          popupHeight,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          align,
        }),
      );
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [anchorEl, align, lineNumber, text]);

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && trimmed) {
      event.preventDefault();
      event.stopPropagation();
      onSave(trimmed);
    }
  };

  const inlineStyle: React.CSSProperties | undefined = isDesktop
    ? coords
      ? { top: coords.top, left: coords.left, width: coords.width }
      : { visibility: "hidden", width: POPUP_WIDTH }
    : keyboardInset > 0
      ? { bottom: keyboardInset }
      : undefined;

  const content = (
    <div
      className="fixed inset-0 z-50"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <motion.div
        data-testid="backdrop"
        className="fixed inset-0 z-40 bg-black/30 lg:bg-transparent"
        onClick={(event) => {
          event.stopPropagation();
          onCancel();
        }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.15, ease: "easeInOut" }}
      />

      <motion.div
        ref={popupRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-comment-composer="true"
        data-comment-anchor="true"
        data-comment-align={align}
        style={inlineStyle}
        initial={{ opacity: 0, y: isDesktop ? -6 : 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className={cn(
          "fixed z-50 overflow-hidden border border-border bg-popover text-popover-foreground shadow-xl lg:shadow-lg",
          "inset-x-0 bottom-0 w-full rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]",
          "lg:inset-x-auto lg:bottom-auto lg:rounded-2xl lg:pb-0",
        )}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-2 pt-3.5 pr-11 pb-2.5 pl-4">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquare
              size={15}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-semibold text-foreground">
                  {title}
                </p>
                <span className="shrink-0 rounded-md bg-input px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                  {rangeCode}
                </span>
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {contextLabel ?? `Comment on ${range}`}
              </p>
            </div>
          </div>

          <Button
            variant="icon"
            size="icon"
            type="button"
            aria-label="Close"
            onClick={onCancel}
            className="absolute top-2.5 right-2.5 size-7 shrink-0 rounded-full p-1 text-muted-foreground hover:text-foreground"
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </header>

        <div className="space-y-2.5 px-4 pb-4">
          {sourceText?.trim() && (
            <p
              className="truncate rounded-r-md border-l-2 border-ring/60 bg-input/60 px-2.5 py-1.5 font-mono text-xs text-muted-foreground"
              title={sourceText}
            >
              {sourceText}
            </p>
          )}

          <div className="w-full overflow-hidden rounded-2xl border-2 border-transparent bg-input shadow-xs transition-colors has-[:focus]:border-ring">
            <TextareaUI
              ref={textareaRef}
              theme="outline"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="Leave a comment…"
              aria-label="Comment text"
              rows={2}
              className="min-h-20 max-h-48 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[15px] leading-relaxed text-foreground placeholder:text-muted-foreground"
            />
            <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
              <div className="flex items-center gap-1.5">
                {existing ? (
                  <Button
                    variant="icon"
                    size="icon"
                    type="button"
                    aria-label="Delete comment"
                    onClick={onRemove}
                    className="size-8 rounded-full p-1.5 text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </Button>
                ) : (
                  <span className="hidden pl-1.5 text-[11px] text-muted-foreground lg:inline">
                    ⌘↵ / Ctrl+↵
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={onCancel}
                  className="h-8 rounded-full px-3 text-xs font-medium text-muted-foreground hover:bg-background/60 hover:text-foreground dark:hover:bg-background/40"
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  type="button"
                  disabled={!trimmed}
                  onClick={() => onSave(trimmed)}
                  className="h-8 rounded-full bg-zinc-900 px-3.5 text-xs font-semibold text-white shadow-none hover:bg-zinc-800 disabled:bg-zinc-300 disabled:text-zinc-500 disabled:opacity-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 dark:disabled:bg-zinc-700 dark:disabled:text-zinc-400"
                >
                  {existing ? "Update" : "Comment"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(content, document.body);
};
