"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { Check, MessageSquare, RotateCcw, X } from "lucide-react";
import type { CommentThread } from "coding-agent/protocol";
import {
  computeCommentPopupPosition,
  type CommentPopupAlign,
  type PopupCoords,
} from "./comment-composer";
import {
  deriveCommentThreadStatus,
  type CommentThreadStatus,
} from "@/lib/features/code/comment-threads/thread-status";
import { Button } from "@/components/ui/button";
import { useKeyboardInset } from "@/components/ui/dropdown";
import { Textarea as TextareaUI } from "@/components/ui/textarea";
import { Response } from "@/components/chat/response";
import { usePendingComments } from "@/components/code/comments/pending-comments-provider";
import { cn } from "@/lib/utils/helpers";

/** Spec D8: bottom sheet on mobile (`<= 820px`), floating panel above. */
export const COMMENT_THREAD_MOBILE_BREAKPOINT = 820;
const PANEL_WIDTH = 380;

function readIsDesktop(): boolean {
  return typeof window !== "undefined"
    ? window.innerWidth > COMMENT_THREAD_MOBILE_BREAKPOINT
    : true;
}

export interface ThreadConversationProps {
  thread: CommentThread;
  isRunning: boolean;
  activeTurnThreadIds: readonly string[];
  onResolveThread?: (threadId: string, resolved: boolean) => void;
  /** Custom reply-to-pending handler (chat cards compute turn metadata). */
  onAddReply?: (thread: CommentThread, text: string) => void;
  /** Optional status override when the caller already derived thread status. */
  status?: CommentThreadStatus;
  className?: string;
}

/**
 * Full thread history plus Reply / Resolve / Reopen controls. Shared by the
 * floating panel and the collapsible header archive so both stay identical.
 */
export const ThreadConversation: React.FC<ThreadConversationProps> = ({
  thread,
  isRunning,
  activeTurnThreadIds,
  onResolveThread,
  onAddReply,
  status: statusOverride,
  className,
}) => {
  const { comments, upsert } = usePendingComments();
  const existingDraft = useMemo(
    () => comments.find((comment) => comment.threadId === thread.id),
    [comments, thread.id],
  );
  const [text, setText] = useState(() => existingDraft?.text ?? "");
  const status =
    statusOverride ??
    deriveCommentThreadStatus(thread, {
      isRunning,
      activeTurnThreadIds,
    });
  const trimmed = text.trim();
  const resolveDisabled = isRunning || !onResolveThread;

  const submitReply = () => {
    if (!trimmed) return;
    if (onAddReply) {
      onAddReply(thread, trimmed);
      setText("");
      return;
    }
    const base = {
      id: existingDraft?.id ?? crypto.randomUUID(),
      threadId: thread.id,
      startLine: thread.anchor.startLine,
      endLine: thread.anchor.endLine,
      lineText: thread.anchor.excerpt,
      text: trimmed,
      createdAt: existingDraft?.createdAt ?? Date.now(),
    };
    if (thread.anchor.kind === "file") {
      upsert({ ...base, kind: "file", file: thread.anchor.path });
    } else {
      upsert({
        ...base,
        kind: "response",
        messageId: thread.anchor.messageId,
        turnNumber: 0,
      });
    }
    setText("");
  };

  const handleTextareaKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (event.key === "Escape") return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && trimmed) {
      event.preventDefault();
      event.stopPropagation();
      submitReply();
    }
  };

  return (
    <div className={cn("space-y-3", className)}>
      {(status === "replying" || status === "no_reply") && (
        <div className="flex items-center gap-2 text-xs">
          {status === "replying" ? (
            <span
              role="status"
              className="rounded-md bg-secondary px-2 py-0.5 font-medium text-muted-foreground"
            >
              Replying…
            </span>
          ) : (
            <span className="rounded-md bg-secondary px-2 py-0.5 font-medium text-muted-foreground">
              No reply
            </span>
          )}
        </div>
      )}

      <div className="space-y-2.5" data-testid="comment-thread-messages">
        {thread.messages.map((message) => (
          <div
            key={message.id}
            data-author={message.author}
            className={cn(
              "rounded-lg border px-3 py-2 text-sm",
              message.author === "user"
                ? "border-border bg-background"
                : "border-border bg-secondary/50",
            )}
          >
            <p className="mb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              {message.author === "user" ? "You" : "Agent"}
            </p>
            <Response className="text-sm leading-relaxed">
              {message.text}
            </Response>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {thread.resolved ? (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={resolveDisabled}
            onClick={() => onResolveThread?.(thread.id, false)}
            className="h-8 rounded-lg px-2.5 text-[13px] font-medium"
          >
            <RotateCcw size={14} aria-hidden="true" />
            Reopen
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={resolveDisabled}
            onClick={() => onResolveThread?.(thread.id, true)}
            className="h-8 rounded-lg px-2.5 text-[13px] font-medium"
          >
            <Check size={14} aria-hidden="true" />
            Resolve
          </Button>
        )}
      </div>

      <div className="w-full overflow-hidden rounded-xl border border-border bg-background transition-colors has-[:focus]:border-ring">
        <TextareaUI
          theme="outline"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleTextareaKeyDown}
          placeholder={thread.resolved ? "Reply to reopen…" : "Reply…"}
          aria-label="Reply text"
          rows={2}
          className="min-h-16 max-h-40 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground"
        />
        <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2">
          <span className="hidden pl-1 text-[11px] text-muted-foreground min-[821px]:inline">
            ⌘↵ / Ctrl+↵
          </span>
          <Button
            size="sm"
            type="button"
            disabled={!trimmed}
            onClick={submitReply}
            className="h-8 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background shadow-none hover:bg-foreground/90 disabled:bg-secondary-accent disabled:text-muted-foreground disabled:opacity-100"
          >
            Add to message
          </Button>
        </div>
      </div>
    </div>
  );
};

export interface CommentThreadPanelProps {
  thread: CommentThread;
  anchorEl?: HTMLElement | null;
  /** Relocated start line shown in the header; defaults to the anchor's. */
  anchorStartLine?: number;
  anchorEndLine?: number;
  align?: CommentPopupAlign;
  isRunning?: boolean;
  activeTurnThreadIds?: readonly string[];
  onResolveThread?: (threadId: string, resolved: boolean) => void;
  onAddReply?: (thread: CommentThread, text: string) => void;
  status?: CommentThreadStatus;
  onClose: () => void;
}

/**
 * Non-modal floating panel anchored to a code line (spec D8). On mobile it
 * docks to the bottom as a sheet so the code never jumps or shrinks.
 */
export const CommentThreadPanel: React.FC<CommentThreadPanelProps> = ({
  thread,
  anchorEl = null,
  anchorStartLine,
  anchorEndLine,
  align = "bottom-right",
  isRunning = false,
  activeTurnThreadIds = [],
  onResolveThread,
  onAddReply,
  status,
  onClose,
}) => {
  const closeAndFocusAnchor = useCallback(() => {
    onClose();
    if (anchorEl && anchorEl.isConnected) {
      anchorEl.focus({ preventScroll: true });
    }
  }, [anchorEl, onClose]);
  const [isDesktop, setIsDesktop] = useState<boolean>(readIsDesktop);
  const [coords, setCoords] = useState<PopupCoords | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const keyboardInset = useKeyboardInset(true);

  const startLine = anchorStartLine ?? thread.anchor.startLine;
  const endLine = anchorEndLine ?? thread.anchor.endLine;
  const isRange = startLine !== endLine;
  const rangeCode = isRange ? `L${startLine}–${endLine}` : `L${startLine}`;
  const dialogLabel = isRange
    ? `Comment thread on lines ${startLine}–${endLine}`
    : `Comment thread on line ${startLine}`;

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusAnchor();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeAndFocusAnchor]);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const desktop = readIsDesktop();
      setIsDesktop(desktop);
      if (!desktop) {
        setCoords(null);
        return;
      }
      const panelHeight = panelRef.current?.getBoundingClientRect().height ?? 0;
      const resolvedAnchor =
        anchorEl && anchorEl.isConnected ? anchorEl : null;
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
          popupHeight: panelHeight,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          align,
          preferredWidth: PANEL_WIDTH,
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
  }, [anchorEl, align, thread.id]);

  const inlineStyle: React.CSSProperties | undefined = isDesktop
    ? coords
      ? { top: coords.top, left: coords.left, width: coords.width }
      : { visibility: "hidden", width: PANEL_WIDTH }
    : keyboardInset > 0
      ? { bottom: keyboardInset }
      : undefined;

  const content = (
    <div
      className="pointer-events-none fixed inset-0 z-50"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="false"
        aria-label={dialogLabel}
        data-testid="comment-thread-panel"
        data-comment-panel="true"
        data-thread-id={thread.id}
        data-layout={isDesktop ? "popover" : "sheet"}
        style={inlineStyle}
        initial={{ opacity: 0, y: isDesktop ? -6 : 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className={cn(
          "pointer-events-auto fixed z-50 flex max-h-[80vh] flex-col overflow-hidden border border-border bg-popover text-popover-foreground shadow-xl",
          "max-[820px]:inset-x-0 max-[820px]:top-auto max-[820px]:bottom-0 max-[820px]:w-full max-[820px]:rounded-t-2xl max-[820px]:pb-[max(1rem,env(safe-area-inset-bottom))]",
          "min-[821px]:rounded-2xl min-[821px]:shadow-lg",
        )}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start gap-2 border-b border-border pt-3 pr-11 pb-2.5 pl-4">
          <div className="flex min-w-0 items-center gap-2">
            <MessageSquare
              size={15}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-semibold text-foreground">
                  Comment thread
                </p>
                <span className="shrink-0 rounded-md bg-input px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                  {rangeCode}
                </span>
                {(thread.resolved || status === "resolved") && (
                  <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    Resolved
                  </span>
                )}
              </div>
            </div>
          </div>
          <Button
            variant="icon"
            size="icon"
            type="button"
            aria-label="Close"
            onClick={closeAndFocusAnchor}
            className="absolute top-2.5 right-2.5 size-7"
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 scrollbar-custom">
          <ThreadConversation
            thread={thread}
            isRunning={isRunning}
            activeTurnThreadIds={activeTurnThreadIds}
            onResolveThread={onResolveThread}
            onAddReply={onAddReply}
            status={status}
          />
        </div>
      </motion.div>
    </div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(content, document.body);
};
