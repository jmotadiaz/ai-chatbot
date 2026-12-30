"use client";

import * as React from "react";
import Link from "next/link";
import { Check, ChevronRight, MessageSquare, RotateCcw } from "lucide-react";
import type { CommentAnchor, CommentThread } from "coding-agent/protocol";
import type {
  CommentThreadCard,
  CommentThreadStatus,
} from "@/lib/features/code/transcript-projector";
import { Response } from "@/components/chat/response";
import { Button } from "@/components/ui/button";
import { fileViewHref } from "@/lib/features/code/file-browser/file-links";
import { useCodingAgentSessionIds } from "@/components/code/session-ids-context";
import { cn } from "@/lib/utils/helpers";

function anchorLines(anchor: CommentAnchor): string {
  return anchor.startLine === anchor.endLine
    ? `L${anchor.startLine}`
    : `L${anchor.startLine}–${anchor.endLine}`;
}

function anchorLocation(anchor: CommentAnchor): string {
  const lines = anchorLines(anchor);
  if (anchor.kind === "file") {
    return `${anchor.path} · ${lines}`;
  }
  return `Response ${lines}`;
}

function anchorRowLabel(anchor: CommentAnchor): string {
  if (anchor.kind === "file") {
    const base = anchor.path.split("/").pop() || anchor.path;
    return `${base}:${anchorLines(anchor)}`;
  }
  return `Response ${anchorLines(anchor)}`;
}

function statusLabel(status: CommentThreadStatus): string | null {
  switch (status) {
    case "replying":
      return "Replying…";
    case "no_reply":
      return "No reply";
    case "resolved":
      return "Resolved";
    default:
      return null;
  }
}

function latestSummaryText(card: CommentThreadCard): string {
  const exchange = card.exchange;
  for (let index = exchange.length - 1; index >= 0; index -= 1) {
    const message = exchange[index];
    if (message?.text.trim()) {
      return message.text.replace(/```[\s\S]*?```/g, "…").replace(/\s+/g, " ");
    }
  }
  return "";
}

function scrollToResponseMessage(messageId: string): void {
  if (typeof document === "undefined") return;
  const target = Array.from(
    document.querySelectorAll<HTMLElement>('[data-role="assistant"]'),
  ).find((element) => element.getAttribute("data-message-id") === messageId);
  if (!target) return;
  target.scrollIntoView?.({ behavior: "smooth", block: "center" });
  target.setAttribute("data-highlighted", "true");
  window.setTimeout(() => target.removeAttribute("data-highlighted"), 1600);
}

function ThreadStatusBadge({
  status,
}: {
  status: CommentThreadStatus;
}) {
  const label = statusLabel(status);
  if (!label) return null;
  const tone =
    status === "no_reply"
      ? "border-amber-500/40 text-amber-700 dark:text-amber-300"
      : status === "replying"
        ? "border-blue-500/40 text-blue-700 dark:text-blue-300"
        : "border-border text-muted-foreground";
  return (
    <span
      data-testid="thread-status"
      data-status={status}
      role={status === "replying" ? "status" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-medium",
        tone,
      )}
    >
      {label}
    </span>
  );
}

export interface CommentThreadCardsProps {
  userMessageId: string;
  cards: readonly CommentThreadCard[];
  /** The last user message with comments opens its cards by default. */
  defaultOpen: boolean;
  openOverrides: Readonly<Record<string, boolean>>;
  onToggleCard: (cardKey: string, open: boolean) => void;
  isCardLatestForThread: (threadId: string) => boolean;
  onShowLatestThreadCard: (threadId: string) => void;
  threadStatusOf: (thread: CommentThread) => CommentThreadStatus;
  isRunning: boolean;
  /** Editable chat only; read-only views never render cards. */
  onAddReply?: (thread: CommentThread, text: string) => void;
  onSetResolved?: (threadId: string, resolved: boolean) => Promise<boolean>;
  /** Ticket 06 hook; defaults to scrolling/highlighting the response block. */
  onShowInResponse?: (anchor: CommentAnchor, threadId?: string) => void;
}

const CommentThreadCardView: React.FC<{
  card: CommentThreadCard;
  cardKey: string;
  open: boolean;
  onToggle: () => void;
  isLatestForThread: boolean;
  status: CommentThreadStatus;
  isRunning: boolean;
  onShowLatestThreadCard: () => void;
  onAddReply?: (thread: CommentThread, text: string) => void;
  onSetResolved?: (threadId: string, resolved: boolean) => Promise<boolean>;
  onShowInResponse?: (anchor: CommentAnchor, threadId?: string) => void;
}> = ({
  card,
  cardKey,
  open,
  onToggle,
  isLatestForThread,
  status,
  isRunning,
  onShowLatestThreadCard,
  onAddReply,
  onSetResolved,
  onShowInResponse,
}) => {
  const { thread } = card;
  const sessionIds = useCodingAgentSessionIds();
  const [replyText, setReplyText] = React.useState("");
  const trimmedReply = replyText.trim();
  const anchor = thread.anchor;
  const summary = latestSummaryText(card);

  const submitReply = () => {
    if (!trimmedReply) return;
    onAddReply?.(thread, trimmedReply);
    setReplyText("");
  };

  const resolveLabel = thread.resolved ? "Reopen" : "Resolve";

  return (
    <article
      id={`comment-card-${thread.id}-${card.userMessageId}`}
      data-testid="comment-thread-card"
      data-card-key={cardKey}
      data-thread-id={thread.id}
      data-user-message-id={card.userMessageId}
      className="rounded-lg border border-border bg-background"
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`Toggle comment on ${anchorLocation(anchor)}`}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <MessageSquare
            size={14}
            aria-hidden="true"
            className="shrink-0 text-blue-700 dark:text-blue-300"
          />
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {anchorRowLabel(anchor)}
          </span>
          {!open && summary && (
            <span className="min-w-0 truncate text-sm text-muted-foreground">
              {summary}
            </span>
          )}
          <ThreadStatusBadge status={status} />
          <ChevronRight
            size={14}
            aria-hidden="true"
            className={cn(
              "ml-auto shrink-0 transition-transform",
              open && "rotate-90",
            )}
          />
        </button>
        {anchor.kind === "file" ? (
          <Link
            href={
              sessionIds
                ? fileViewHref(
                    sessionIds.project,
                    sessionIds.sessionId,
                    anchor.path,
                  )
                : "#"
            }
            className="shrink-0 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Open file
          </Link>
        ) : (
          <button
            type="button"
            onClick={() =>
              onShowInResponse
                ? onShowInResponse(anchor, thread.id)
                : scrollToResponseMessage(anchor.messageId)
            }
            className="shrink-0 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Show in response
          </button>
        )}
      </div>

      {open && (
        <div className="border-t border-border px-3 py-2.5">
          <div
            data-testid="comment-thread-excerpt"
            className="mb-2 overflow-x-auto rounded-md bg-secondary px-2 py-1 font-mono text-xs text-muted-foreground"
            title={anchor.excerpt}
          >
            {anchor.excerpt}
          </div>
          <div className="flex flex-col gap-2">
            {card.exchange.map((message) => (
              <div
                key={message.id}
                data-testid={`comment-thread-message-${message.author}`}
              >
                <div className="mb-0.5 text-xs font-semibold text-muted-foreground">
                  {message.author === "agent" ? "Coding Agent" : "You"}
                </div>
                {message.author === "agent" ? (
                  <div data-testid="comment-thread-reply">
                    <Response>{message.text}</Response>
                  </div>
                ) : (
                  <div className="text-sm whitespace-pre-line wrap-anywhere">
                    {message.text}
                  </div>
                )}
              </div>
            ))}
          </div>

          {isLatestForThread ? (
            <div className="mt-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {thread.resolved ? "Resolved thread" : "Comment thread"}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isRunning}
                  onClick={() => {
                    void onSetResolved?.(thread.id, !thread.resolved);
                  }}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  {thread.resolved ? (
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Check className="size-3.5" aria-hidden="true" />
                  )}
                  {resolveLabel}
                </Button>
              </div>
              <div className="rounded-lg border border-border">
                <textarea
                  value={replyText}
                  onChange={(event) => setReplyText(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      (event.metaKey || event.ctrlKey)
                    ) {
                      event.preventDefault();
                      submitReply();
                    }
                  }}
                  rows={2}
                  placeholder={thread.resolved ? "Reply to reopen…" : "Reply…"}
                  aria-label={thread.resolved ? "Reply to reopen" : "Reply"}
                  className="w-full resize-none rounded-t-lg bg-transparent px-2.5 py-2 text-sm outline-none"
                />
                <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5">
                  <span className="text-xs text-muted-foreground">
                    ⌘↵ add to message
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!trimmedReply}
                    onClick={submitReply}
                    className="h-7 px-2 text-xs"
                  >
                    Add to message
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div
              data-testid="comment-thread-continues"
              className="mt-2 flex items-center gap-2 text-xs text-muted-foreground"
            >
              <span>Continues in a later message</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onShowLatestThreadCard}
                className="h-7 px-2 text-xs"
              >
                Show
              </Button>
            </div>
          )}
        </div>
      )}

      {!open && !isLatestForThread && (
        <div
          data-testid="comment-thread-continues-collapsed"
          className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span>Continues in a later message</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onShowLatestThreadCard}
            className="h-7 px-2 text-xs"
          >
            Show
          </Button>
        </div>
      )}
    </article>
  );
};

export const CommentThreadCards: React.FC<CommentThreadCardsProps> = ({
  userMessageId,
  cards,
  defaultOpen,
  openOverrides,
  onToggleCard,
  isCardLatestForThread,
  onShowLatestThreadCard,
  threadStatusOf,
  isRunning,
  onAddReply,
  onSetResolved,
  onShowInResponse,
}) => {
  if (cards.length === 0) return null;
  const count = cards.length;
  return (
    <section
      data-testid="comment-thread-cards"
      data-user-message-id={userMessageId}
      aria-label={`${count} comment${count === 1 ? "" : "s"} on this message`}
      className="mb-4 rounded-xl border border-border bg-secondary/30 p-2"
    >
      <div className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground">
        <MessageSquare size={13} aria-hidden="true" />
        <span>
          {count} comment{count === 1 ? "" : "s"}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {cards.map((card) => {
          const cardKey = `${card.userMessageId}:${card.thread.id}`;
          const open = openOverrides[cardKey] ?? defaultOpen;
          return (
            <CommentThreadCardView
              key={cardKey}
              card={card}
              cardKey={cardKey}
              open={open}
              onToggle={() => onToggleCard(cardKey, !open)}
              isLatestForThread={isCardLatestForThread(card.thread.id)}
              status={threadStatusOf(card.thread)}
              isRunning={isRunning}
              onShowLatestThreadCard={() =>
                onShowLatestThreadCard(card.thread.id)
              }
              onAddReply={onAddReply}
              onSetResolved={onSetResolved}
              onShowInResponse={onShowInResponse}
            />
          );
        })}
      </div>
    </section>
  );
};
