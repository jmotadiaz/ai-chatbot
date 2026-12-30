"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CommentThread } from "coding-agent/protocol";
import { CodingAgentMarkdownAnchor } from "./coding-agent-markdown-anchor";
import { CommentableMarkdown } from "./commentable-markdown";
import {
  CommentComposer,
  type CommentPopupAlign,
} from "./file-browser/comment-composer";
import { CommentThreadPanel } from "./file-browser/comment-thread-panel";
import { usePendingComments } from "./comments/pending-comments-provider";
import type {
  LineRange,
  ResponsePendingComment,
} from "@/lib/features/code/pending-comments/types";
import type { CommentThreadStatus } from "@/lib/features/code/transcript-projector";
import { deriveCommentThreadStatus } from "@/lib/features/code/comment-threads/thread-status";
import { Response } from "@/components/chat/response";

const COMPONENTS = { a: CodingAgentMarkdownAnchor };
const NO_COMMENTS: readonly ResponsePendingComment[] = [];
const NO_THREADS: readonly CommentThread[] = [];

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
  activeTurnThreadIds?: readonly string[];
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
  activeTurnThreadIds,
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
  // Floating panels do not stack: at most one response thread floats at a time.
  const expandedThreads = useMemo(
    () => {
      const openExpanded = openThreads.filter((thread) =>
        expandedSet.has(thread.id),
      );
      const last = openExpanded.at(-1);
      return last ? [last] : NO_THREADS;
    },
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
          return current.has(threadId) && current.size === 1
            ? current
            : new Set([threadId]);
        }
        if (!current.has(threadId)) return current;
        return new Set();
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

  const containerRef = useRef<HTMLDivElement>(null);
  const [anchorEls, setAnchorEls] = useState<
    Readonly<Record<string, HTMLElement | null>>
  >({});
  const threadAnchorElement = useCallback(
    (thread: CommentThread, explicit?: HTMLElement | null) =>
      explicit ??
      (containerRef.current?.querySelector<HTMLElement>(
        `[data-comment-marker="${thread.anchor.startLine}"]`,
      ) ||
        containerRef.current?.querySelector<HTMLElement>(
          `[data-comment-block="${thread.anchor.startLine}"]`,
        ) ||
        containerRef.current?.querySelector<HTMLElement>(
          `[data-line-number="${thread.anchor.startLine}"]`,
        ) ||
        null),
    [],
  );
  useEffect(() => {
    setAnchorEls((current) => {
      let next: Record<string, HTMLElement | null> | null = null;
      for (const thread of expandedThreads) {
        const existing = current[thread.id];
        if (existing && existing.isConnected) continue;
        const resolved = threadAnchorElement(thread, existing);
        if (!resolved) continue;
        if (!next) next = { ...current };
        next[thread.id] = resolved;
      }
      return next ?? current;
    });
  }, [expandedThreads, threadAnchorElement]);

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
        setAnchorEls((current) => ({
          ...current,
          [covered.id]: threadAnchorElement(covered, anchorEl),
        }));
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
    [openThreads, toggleThread, threadAnchorElement],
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

  const handlePanelResolve = useCallback(
    (threadId: string, resolved: boolean) => {
      if (!onResolveCommentThread) return;
      Promise.resolve(onResolveCommentThread(threadId, resolved))
        .then((ok) => {
          if (ok && resolved) collapseThread(threadId);
        })
        .catch(() => {
          // The rejection is surfaced by the session store; keep the panel open.
        });
    },
    [onResolveCommentThread, collapseThread],
  );

  return (
    <div ref={containerRef} className="contents">
      <CommentableMarkdown
        content={children}
        commentedStartLines={commentedStartLines}
        selectedLine={selectedLine}
        onSelectRange={onSelectRange}
        openThreadLines={openThreadLines}
        expandedThreadLines={expandedThreadLines}
        showCodeLineNumbers={false}
      />
      {expandedThreads.map((thread) => (
        <CommentThreadPanel
          key={thread.id}
          thread={thread}
          anchorEl={anchorEls[thread.id] ?? threadAnchorElement(thread)}
          align="bottom-left"
          isRunning={isRunning}
          activeTurnThreadIds={activeTurnThreadIds}
          status={
            commentThreadStatus
              ? commentThreadStatus(thread)
              : deriveCommentThreadStatus(thread, {
                  isRunning,
                  activeTurnThreadIds,
                })
          }
          onResolveThread={
            onResolveCommentThread ? handlePanelResolve : undefined
          }
          onAddReply={onAddCommentReply}
          onClose={() => collapseThread(thread.id)}
        />
      ))}
      {renderComposer()}
    </div>
  );
};

export interface AgentResponseProps {
  children: string;
  messageId?: string;
  turnNumber?: number;
  responseComments?: readonly ResponsePendingComment[];
  responseThreads?: readonly CommentThread[];
  expandedThreadIds?: ReadonlySet<string>;
  activeTurnThreadIds?: readonly string[];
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
  activeTurnThreadIds,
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
        activeTurnThreadIds={activeTurnThreadIds}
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
