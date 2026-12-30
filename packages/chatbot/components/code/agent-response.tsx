"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Check, MessageSquare, RotateCcw, X } from "lucide-react";
import type { CommentThread } from "coding-agent/protocol";
import { CodingAgentMarkdownAnchor } from "./coding-agent-markdown-anchor";
import { CommentableMarkdown } from "./commentable-markdown";
import {
  CommentComposer,
  type CommentPopupAlign,
} from "./file-browser/comment-composer";
import { usePendingComments } from "./comments/pending-comments-provider";
import type {
  LineRange,
  ResponsePendingComment,
} from "@/lib/features/code/pending-comments/types";
import type { CommentThreadStatus } from "@/lib/features/code/transcript-projector";
import {
  parseMarkdownBlocks,
  type MarkdownBlock,
} from "@/lib/features/code/markdown-comment-blocks";
import { Response } from "@/components/chat/response";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/helpers";

const COMPONENTS = { a: CodingAgentMarkdownAnchor };
const NO_COMMENTS: readonly ResponsePendingComment[] = [];
const NO_THREADS: readonly CommentThread[] = [];

function fallbackCommentThreadStatus(
  thread: CommentThread,
): CommentThreadStatus {
  if (thread.resolved) return "resolved";
  const lastMessage = thread.messages[thread.messages.length - 1];
  return lastMessage?.author === "user" ? "no_reply" : "answered";
}

function anchorRangeLabel(thread: CommentThread): string {
  const { startLine, endLine } = thread.anchor;
  return startLine === endLine
    ? `Response · L${startLine}`
    : `Response · L${startLine}–${endLine}`;
}

const InlineThreadStatusBadge: React.FC<{
  status: CommentThreadStatus;
  resolved: boolean;
}> = ({ status, resolved }) => {
  const label = resolved
    ? "Resolved"
    : status === "replying"
      ? "Replying…"
      : status === "no_reply"
        ? "No reply"
        : status === "resolved"
          ? "Resolved"
          : null;
  if (!label) return null;
  const effectiveStatus = resolved ? "resolved" : status;
  const tone =
    effectiveStatus === "no_reply"
      ? "border-amber-500/40 text-amber-700 dark:text-amber-300"
      : effectiveStatus === "replying"
        ? "border-blue-500/40 text-blue-700 dark:text-blue-300"
        : "border-border text-muted-foreground";
  return (
    <span
      data-testid="inline-thread-status"
      data-status={effectiveStatus}
      role={effectiveStatus === "replying" ? "status" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-medium",
        tone,
      )}
    >
      {label}
    </span>
  );
};

interface InlineThreadPanelProps {
  thread: CommentThread;
  status: CommentThreadStatus;
  isRunning: boolean;
  onCollapse: () => void;
  onResolveCommentThread?: (threadId: string, resolved: boolean) => Promise<boolean>;
  onAddCommentReply?: (thread: CommentThread, text: string) => void;
}

const InlineThreadPanel: React.FC<InlineThreadPanelProps> = ({
  thread,
  status,
  isRunning,
  onCollapse,
  onResolveCommentThread,
  onAddCommentReply,
}) => {
  const [replyText, setReplyText] = useState("");
  const trimmedReply = replyText.trim();

  const submitReply = () => {
    if (!trimmedReply) return;
    onAddCommentReply?.(thread, trimmedReply);
    setReplyText("");
  };

  const handleResolve = () => {
    if (!onResolveCommentThread) return;
    const nextResolved = !thread.resolved;
    Promise.resolve(onResolveCommentThread(thread.id, nextResolved))
      .then((ok) => {
        if (ok && nextResolved) onCollapse();
      })
      .catch(() => {
        // The rejection is surfaced by the session store; keep the thread open.
      });
  };

  return (
    <section
      data-testid="inline-comment-thread"
      data-thread-id={thread.id}
      data-inline-thread-id={thread.id}
      aria-label={`Comment thread on ${anchorRangeLabel(thread)}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onCollapse();
      }}
      className="mx-3 mt-1 mb-3 rounded-lg border border-border bg-background shadow-sm"
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <MessageSquare
          size={13}
          aria-hidden="true"
          className="shrink-0 text-blue-700 dark:text-blue-300"
        />
        <span className="font-mono text-xs text-muted-foreground">
          {anchorRangeLabel(thread)}
        </span>
        <InlineThreadStatusBadge
          status={status}
          resolved={thread.resolved}
        />
        <Button
          type="button"
          variant="icon"
          size="icon"
          aria-label="Collapse thread"
          title="Collapse thread"
          onClick={onCollapse}
          className="ml-auto size-7"
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </header>

      <div
        data-testid="inline-thread-messages"
        className="flex flex-col gap-2 px-3 py-2.5"
      >
        {thread.messages.map((message) => (
          <div
            key={message.id}
            data-testid={`inline-thread-message-${message.author}`}
            data-author={message.author}
          >
            <div className="mb-0.5 text-xs font-semibold text-muted-foreground">
              {message.author === "agent" ? "Coding Agent" : "You"}
            </div>
            <div className="text-sm wrap-anywhere">
              <Response components={COMPONENTS}>{message.text}</Response>
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
        <span className="text-xs text-muted-foreground">Comment thread</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isRunning}
          onClick={handleResolve}
          className="h-7 gap-1 px-2 text-xs"
        >
          {thread.resolved ? (
            <RotateCcw className="size-3.5" aria-hidden="true" />
          ) : (
            <Check className="size-3.5" aria-hidden="true" />
          )}
          {thread.resolved ? "Reopen" : "Resolve"}
        </Button>
      </div>

      <div className="border-t border-border px-3 py-2">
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
                event.stopPropagation();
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
    </section>
  );
};

interface SelectedResponseAnchor extends LineRange {
  anchorEl: HTMLElement | null;
  align: CommentPopupAlign;
}

interface CommentableResponseProps {
  children: string;
  messageId: string;
  turnNumber: number;
  responseComments?: readonly ResponsePendingComment[];
  responseThreads?: readonly CommentThread[];
  expandedThreadIds?: ReadonlySet<string>;
  commentThreadStatus?: (thread: CommentThread) => CommentThreadStatus;
  isRunning?: boolean;
  onToggleResponseThread?: (threadId: string) => void;
  onSetResponseThreadExpanded?: (
    threadId: string,
    expanded: boolean,
  ) => void;
  onResolveCommentThread?: (
    threadId: string,
    resolved: boolean,
  ) => Promise<boolean>;
  onAddCommentReply?: (thread: CommentThread, text: string) => void;
}

const CommentableResponse: React.FC<CommentableResponseProps> = ({
  children,
  messageId,
  turnNumber,
  responseComments,
  responseThreads,
  expandedThreadIds,
  commentThreadStatus,
  isRunning = false,
  onToggleResponseThread,
  onSetResponseThreadExpanded,
  onResolveCommentThread,
  onAddCommentReply,
}) => {
  const { byMessageId, upsert, remove } = usePendingComments();
  const comments = byMessageId.get(messageId) ?? responseComments ?? NO_COMMENTS;
  const sourceLines = useMemo(() => children.split("\n"), [children]);
  const commentsByStart = useMemo(() => {
    const map = new Map<number, ResponsePendingComment>();
    for (const comment of comments) map.set(comment.startLine, comment);
    return map;
  }, [comments]);
  const openThreads = useMemo(() => {
    if (!responseThreads || responseThreads.length === 0) return NO_THREADS;
    const filtered = responseThreads.filter(
      (thread) =>
        !thread.resolved &&
        thread.anchor.kind === "response" &&
        thread.anchor.messageId === messageId,
    );
    return filtered.length === 0 ? NO_THREADS : filtered;
  }, [responseThreads, messageId]);
  const openThreadLines = useMemo(() => {
    const set = new Set<number>();
    for (const thread of openThreads) {
      for (
        let line = thread.anchor.startLine;
        line <= thread.anchor.endLine;
        line += 1
      ) {
        set.add(line);
      }
    }
    return set;
  }, [openThreads]);
  const commentedStartLines = useMemo(() => {
    const set = new Set<number>(commentsByStart.keys());
    for (const line of openThreadLines) set.add(line);
    return set;
  }, [commentsByStart, openThreadLines]);

  const [localExpanded, setLocalExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const expandedSet = expandedThreadIds ?? localExpanded;
  useEffect(() => {
    setLocalExpanded((current) => {
      if (current.size === 0) return current;
      let changed = false;
      const next = new Set(current);
      for (const id of current) {
        if (openThreads.some((thread) => thread.id === id)) continue;
        next.delete(id);
        changed = true;
      }
      return changed ? next : current;
    });
  }, [openThreads]);
  const expandedThreads = useMemo(
    () => openThreads.filter((thread) => expandedSet.has(thread.id)),
    [openThreads, expandedSet],
  );
  const expandedThreadLines = useMemo(() => {
    const set = new Set<number>();
    for (const thread of expandedThreads) {
      for (
        let line = thread.anchor.startLine;
        line <= thread.anchor.endLine;
        line += 1
      ) {
        set.add(line);
      }
    }
    return set;
  }, [expandedThreads]);

  const setThreadExpanded = useCallback(
    (threadId: string, expanded: boolean) => {
      if (onSetResponseThreadExpanded) {
        onSetResponseThreadExpanded(threadId, expanded);
        return;
      }
      if (onToggleResponseThread) {
        onToggleResponseThread(threadId);
        return;
      }
      if (expandedThreadIds !== undefined) return;
      setLocalExpanded((current) => {
        if (expanded) {
          if (current.has(threadId)) return current;
          const next = new Set(current);
          next.add(threadId);
          return next;
        }
        if (!current.has(threadId)) return current;
        const next = new Set(current);
        next.delete(threadId);
        return next;
      });
    },
    [onSetResponseThreadExpanded, onToggleResponseThread, expandedThreadIds],
  );
  const toggleThread = useCallback(
    (threadId: string) => {
      setThreadExpanded(threadId, !expandedSet.has(threadId));
    },
    [setThreadExpanded, expandedSet],
  );
  const collapseThread = useCallback(
    (threadId: string) => {
      if (onSetResponseThreadExpanded) {
        onSetResponseThreadExpanded(threadId, false);
        return;
      }
      if (onToggleResponseThread) {
        if (expandedSet.has(threadId)) onToggleResponseThread(threadId);
        return;
      }
      if (expandedThreadIds !== undefined) return;
      setLocalExpanded((current) => {
        if (!current.has(threadId)) return current;
        const next = new Set(current);
        next.delete(threadId);
        return next;
      });
    },
    [
      onSetResponseThreadExpanded,
      onToggleResponseThread,
      expandedThreadIds,
      expandedSet,
    ],
  );

  const [selectedAnchor, setSelectedAnchor] =
    useState<SelectedResponseAnchor | null>(null);
  const selectedLine = selectedAnchor?.start ?? null;
  const existingComment =
    selectedLine !== null ? commentsByStart.get(selectedLine) : undefined;

  const onSelectRange = useCallback(
    (
      range: LineRange,
      anchorEl: HTMLElement | null,
      align: CommentPopupAlign = "bottom-left",
    ) => {
      // Uniqueness (spec D7): any selection covered by an open thread toggles
      // that thread inline instead of opening a second new-comment composer.
      const covered = openThreads.find(
        (thread) =>
          thread.anchor.startLine <= range.end &&
          range.start <= thread.anchor.endLine,
      );
      if (covered) {
        setSelectedAnchor(null);
        toggleThread(covered.id);
        return;
      }
      setSelectedAnchor((current) =>
        current &&
        current.start === range.start &&
        current.end === range.end
          ? null
          : { ...range, anchorEl, align },
      );
    },
    [openThreads, toggleThread],
  );

  const saveComment = (text: string) => {
    if (!selectedAnchor) return;
    upsert({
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
    const comment = commentsByStart.get(selectedAnchor.start);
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
          if (comment) remove(comment.id);
          setSelectedAnchor(null);
        }}
        onCancel={() => setSelectedAnchor(null)}
      />
    );
  };

  const markdownBlocks = useMemo(() => parseMarkdownBlocks(children), [children]);
  const panelsByBlockStart = useMemo(() => {
    const map = new Map<number, CommentThread[]>();
    if (expandedThreads.length === 0) return map;
    const blocks = markdownBlocks.filter(
      (block): block is MarkdownBlock => block !== null,
    );
    for (const thread of expandedThreads) {
      const line = thread.anchor.startLine;
      const block =
        blocks.find((candidate) => candidate.start <= line && line <= candidate.end) ??
        blocks.find((candidate) => candidate.start >= line) ??
        blocks[blocks.length - 1];
      if (!block) continue;
      const list = map.get(block.start) ?? [];
      list.push(thread);
      map.set(block.start, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.anchor.startLine - b.anchor.startLine);
    }
    return map;
  }, [expandedThreads, markdownBlocks]);
  const statusOf = commentThreadStatus ?? fallbackCommentThreadStatus;
  const renderBlockFooter = useCallback(
    function renderBlockFooter(block: MarkdownBlock): ReactNode {
      if (panelsByBlockStart.size === 0) return null;
      const threads = panelsByBlockStart.get(block.start);
      if (!threads || threads.length === 0) return null;
      return (
        <>
          {threads.map((thread) => (
            <InlineThreadPanel
              key={thread.id}
              thread={thread}
              status={statusOf(thread)}
              isRunning={isRunning}
              onCollapse={() => collapseThread(thread.id)}
              onResolveCommentThread={onResolveCommentThread}
              onAddCommentReply={onAddCommentReply}
            />
          ))}
        </>
      );
    },
    [
      panelsByBlockStart,
      statusOf,
      isRunning,
      collapseThread,
      onResolveCommentThread,
      onAddCommentReply,
    ],
  );

  return (
    <>
      <CommentableMarkdown
        content={children}
        commentedStartLines={commentedStartLines}
        selectedLine={selectedLine}
        onSelectRange={onSelectRange}
        openThreadLines={openThreadLines}
        expandedThreadLines={expandedThreadLines}
        renderBlockFooter={renderBlockFooter}
        showCodeLineNumbers={false}
      />
      {renderComposer()}
    </>
  );
};

export interface AgentResponseProps {
  children: string;
  messageId?: string;
  turnNumber?: number;
  responseComments?: readonly ResponsePendingComment[];
  responseThreads?: readonly CommentThread[];
  expandedThreadIds?: ReadonlySet<string>;
  commentThreadStatus?: (thread: CommentThread) => CommentThreadStatus;
  isRunning?: boolean;
  onToggleResponseThread?: (threadId: string) => void;
  onSetResponseThreadExpanded?: (
    threadId: string,
    expanded: boolean,
  ) => void;
  onResolveCommentThread?: (
    threadId: string,
    resolved: boolean,
  ) => Promise<boolean>;
  onAddCommentReply?: (thread: CommentThread, text: string) => void;
}

export const AgentResponse: React.FC<AgentResponseProps> = ({
  children,
  messageId,
  turnNumber,
  responseComments,
  responseThreads,
  expandedThreadIds,
  commentThreadStatus,
  isRunning,
  onToggleResponseThread,
  onSetResponseThreadExpanded,
  onResolveCommentThread,
  onAddCommentReply,
}) => {
  if (messageId !== undefined && turnNumber !== undefined) {
    return (
      <CommentableResponse
        messageId={messageId}
        turnNumber={turnNumber}
        responseComments={responseComments}
        responseThreads={responseThreads}
        expandedThreadIds={expandedThreadIds}
        commentThreadStatus={commentThreadStatus}
        isRunning={isRunning}
        onToggleResponseThread={onToggleResponseThread}
        onSetResponseThreadExpanded={onSetResponseThreadExpanded}
        onResolveCommentThread={onResolveCommentThread}
        onAddCommentReply={onAddCommentReply}
      >
        {children}
      </CommentableResponse>
    );
  }
  return <Response components={COMPONENTS}>{children}</Response>;
};
