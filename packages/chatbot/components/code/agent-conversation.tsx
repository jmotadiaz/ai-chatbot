"use client";

import * as React from "react";
import { CodeXml } from "lucide-react";
import type { CommentAnchor, CommentThread } from "coding-agent/protocol";
import { CommentThreadCards } from "./comments/comment-thread-cards";
import { AgentMessage } from "./agent-message";
import { ReActCycleView } from "./react-cycle";
import { TurnFilesChanged } from "./turn-files-changed";
import type { ResponsePendingComment } from "@/lib/features/code/pending-comments/types";
import { ChatNavigation } from "@/components/chat/navigation";
import type { AgentStatus } from "@/lib/features/code/hooks/use-coding-agent";
import { DotsLoadingIcon } from "@/components/ui/icons";
import {
  selectAbandonedBranch,
  type TranscriptProjection,
} from "@/lib/features/code/transcript-projector";
import { useAgentConversationScroll } from "@/lib/features/code/hooks/use-agent-conversation-scroll";
import {
  ConversationBody,
  ConversationContainer,
} from "@/components/chat/conversation-container";
import { ProjectOverview } from "@/components/project/overview";

export interface AgentConversationProps {
  projection: TranscriptProjection;
  className?: string;
  /**
   * Ephemeral React key overrides mapping a persisted user `message.id` to the
   * initial `optimistic-...` key it rendered under before `MESSAGES_SNAPSHOT`,
   * keeping `UserMessage` mounted without replaying its entrance animation.
   */
  renderKeyByMessageId?: ReadonlyMap<string, string>;
  isRunning: boolean;
  status: AgentStatus;
  /**
   * Text of an armed Steering still queued in the worker. The bubble is a
   * read-only derivative of that queue state (never a synthetic Message): it
   * disappears in the same tick the real user message is delivered.
   */
  steeringPending?: string | null;
  /**
   * Stable index from `PendingCommentsStore`; supplied by the main session
   * composer, while subagent views stay read-only and pass nothing.
   */
  responseCommentsByMessageId?: ReadonlyMap<
    string,
    readonly ResponsePendingComment[]
  >;
  /**
   * Message Edit (ADR 0015): id of the user Message being rewritten. It stays
   * rendered, and everything after it is dimmed — the Abandoned Branch the
   * submit will discard. Absent in read-only views, which also get no pencil.
   */
  editingMessageId?: string | null;
  /** Present only in the editable Coding Agent transcript. */
  onEditUserMessage?: (messageId: string) => void;
  /**
   * Comment Thread cards under each user message. Defaults to false so the
   * read-only Subagent view never renders threads or their actions.
   */
  enableCommentThreads?: boolean;
  /** Add a reply draft to PendingCommentsStore for the next send. */
  onAddCommentReply?: (thread: CommentThread, text: string) => void;
  /** Resolve/reopen a thread through the Bridge route. */
  onResolveCommentThread?: (
    threadId: string,
    resolved: boolean,
  ) => Promise<boolean>;
  /** Ticket 06 hook; defaults to scrolling/highlighting the response block. */
  onShowInResponse?: (anchor: CommentAnchor, threadId?: string) => void;
}

function findAssistantMessageElement(messageId: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-role="assistant"]'),
    ).find((element) => element.getAttribute("data-message-id") === messageId) ??
    null
  );
}

function flashElement(element: HTMLElement): void {
  element.scrollIntoView?.({ behavior: "smooth", block: "center" });
  element.setAttribute("data-highlighted", "true");
  window.setTimeout(() => element.removeAttribute("data-highlighted"), 1600);
}

/**
 * Imitates the user message bubble shape (see `UserMessage`) but is its own
 * block: no copy button, no collapse, no actions. Static badge, no timers.
 */
interface SteeringPendingBubbleProps {
  text: string;
}

const SteeringPendingBubble: React.FC<SteeringPendingBubbleProps> = ({ text }) => (
  // No `data-role="user"`: that role marks the scroll anchors prev/next
  // navigation walks, and a derived bubble is not one of them.
  <div data-testid="steering-pending-bubble">
    <div className="mb-6 pt-6">
      <div className="ml-auto w-fit max-w-[92%] lg:max-w-[85%]">
        <div className="flex flex-col">
          <div className="flex flex-col rounded-2xl rounded-tr-sm border border-dashed border-muted-foreground/40 bg-secondary/50 px-4 py-2.5">
            <div className="min-w-0 whitespace-pre-line wrap-anywhere">
              {text}
            </div>
            <span
              data-testid="steering-pending-badge"
              className="mt-2 self-start text-xs text-muted-foreground border border-dashed border-muted-foreground/40 rounded px-2 py-0.5"
            >
              Pendiente de entrega
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
);

export const AgentConversation: React.FC<AgentConversationProps> = ({
  projection,
  className,
  renderKeyByMessageId,
  isRunning,
  status,
  steeringPending,
  responseCommentsByMessageId,
  editingMessageId,
  onEditUserMessage,
  enableCommentThreads = false,
  onAddCommentReply,
  onResolveCommentThread,
  onShowInResponse,
}) => {
  const blocks = projection.blocks;
  const [commentCardOpenOverrides, setCommentCardOpenOverrides] = React.useState<
    Record<string, boolean>
  >({});
  const [expandedResponseThreadIds, setExpandedResponseThreadIds] =
    React.useState<ReadonlySet<string>>(() => new Set());
  const [pendingResponseReveal, setPendingResponseReveal] = React.useState<{
    anchor: Extract<CommentAnchor, { kind: "response" }>;
    threadId?: string;
    nonce: number;
  } | null>(null);
  const revealNonceRef = React.useRef(0);
  const commentCardsByUserMessageId =
    projection.commentCardsByUserMessageId;
  const lastCommentMessageId = React.useMemo(() => {
    if (!enableCommentThreads) return undefined;
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const block = blocks[index];
      if (block?.kind !== "user") continue;
      const cards = commentCardsByUserMessageId.get(block.message.id);
      if (cards && cards.length > 0) return block.message.id;
    }
    return undefined;
  }, [blocks, commentCardsByUserMessageId, enableCommentThreads]);
  const latestCardUserMessageIdByThreadId = React.useMemo(() => {
    const latest = new Map<string, string>();
    if (!enableCommentThreads) return latest;
    for (const block of blocks) {
      if (block.kind !== "user") continue;
      const cards = commentCardsByUserMessageId.get(block.message.id);
      if (!cards) continue;
      for (const card of cards) {
        latest.set(card.thread.id, block.message.id);
      }
    }
    return latest;
  }, [blocks, commentCardsByUserMessageId, enableCommentThreads]);
  const toggleCommentCard = React.useCallback(
    (cardKey: string, open: boolean) => {
      setCommentCardOpenOverrides((current) => ({
        ...current,
        [cardKey]: open,
      }));
    },
    [],
  );
  const responseThreadsByMessageId = React.useMemo(() => {
    const map = new Map<string, CommentThread[]>();
    if (!enableCommentThreads) return map;
    for (const thread of projection.commentThreads) {
      if (thread.resolved || thread.anchor.kind !== "response") continue;
      const list = map.get(thread.anchor.messageId);
      if (list) list.push(thread);
      else map.set(thread.anchor.messageId, [thread]);
    }
    return map;
  }, [projection.commentThreads, enableCommentThreads]);
  const setResponseThreadExpanded = React.useCallback(
    (threadId: string, expanded: boolean) => {
      setExpandedResponseThreadIds((current) => {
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
    [],
  );
  const toggleResponseThread = React.useCallback(
    (threadId: string) => {
      setExpandedResponseThreadIds((current) => {
        const next = new Set(current);
        if (next.has(threadId)) next.delete(threadId);
        else next.add(threadId);
        return next;
      });
    },
    [],
  );
  React.useEffect(() => {
    setExpandedResponseThreadIds((current) => {
      if (current.size === 0) return current;
      const openIds = new Set(
        projection.commentThreads
          .filter(
            (thread) =>
              !thread.resolved && thread.anchor.kind === "response",
          )
          .map((thread) => thread.id),
      );
      let changed = false;
      const next = new Set(current);
      for (const id of current) {
        if (openIds.has(id)) continue;
        next.delete(id);
        changed = true;
      }
      return changed ? next : current;
    });
  }, [projection.commentThreads]);
  const handleShowInResponse = React.useCallback(
    (anchor: CommentAnchor, threadId?: string) => {
      onShowInResponse?.(anchor, threadId);
      if (anchor.kind !== "response") return;
      let resolvedThreadId = threadId;
      if (!resolvedThreadId) {
        const match = projection.commentThreads.find(
          (candidate) =>
            !candidate.resolved &&
            candidate.anchor.kind === "response" &&
            candidate.anchor.messageId === anchor.messageId &&
            candidate.anchor.startLine === anchor.startLine &&
            candidate.anchor.endLine === anchor.endLine,
        );
        resolvedThreadId = match?.id;
      }
      const messageElement = findAssistantMessageElement(anchor.messageId);
      if (messageElement) flashElement(messageElement);
      if (enableCommentThreads && resolvedThreadId) {
        setResponseThreadExpanded(resolvedThreadId, true);
      }
      revealNonceRef.current += 1;
      setPendingResponseReveal({
        anchor,
        threadId: resolvedThreadId,
        nonce: revealNonceRef.current,
      });
    },
    [
      onShowInResponse,
      projection.commentThreads,
      enableCommentThreads,
      setResponseThreadExpanded,
    ],
  );
  React.useEffect(() => {
    if (!pendingResponseReveal) return;
    const { anchor, threadId } = pendingResponseReveal;
    let target: HTMLElement | null = null;
    if (threadId && typeof document !== "undefined") {
      target =
        Array.from(
          document.querySelectorAll<HTMLElement>(
            "[data-inline-thread-id]",
          ),
        ).find(
          (element) =>
            element.getAttribute("data-inline-thread-id") === threadId,
        ) ?? null;
    }
    if (!target) target = findAssistantMessageElement(anchor.messageId);
    if (target) flashElement(target);
  }, [pendingResponseReveal]);
  const showLatestThreadCard = React.useCallback(
    (threadId: string) => {
      const latestUserMessageId =
        latestCardUserMessageIdByThreadId.get(threadId);
      if (!latestUserMessageId) return;
      const cardKey = `${latestUserMessageId}:${threadId}`;
      setCommentCardOpenOverrides((current) => ({
        ...current,
        [cardKey]: true,
      }));
      const target = Array.from(
        document.querySelectorAll<HTMLElement>("[data-card-key]"),
      ).find((element) => element.dataset.cardKey === cardKey);
      if (!target) return;
      target.scrollIntoView?.({ behavior: "smooth", block: "center" });
      target.setAttribute("data-highlighted", "true");
      window.setTimeout(() => target.removeAttribute("data-highlighted"), 1600);
    },
    [latestCardUserMessageIdByThreadId],
  );
  const abandonedBranch = React.useMemo(
    () => selectAbandonedBranch(projection, editingMessageId),
    [projection, editingMessageId],
  );
  const {
    scrollContainerRef,
    showTop,
    showBottom,
    showPrev,
    showNext,
    scrollToTop,
    scrollToBottom,
    scrollToPrev,
    scrollToNext,
  } = useAgentConversationScroll({ blockCount: blocks.length });
  const hasConversationContent = blocks.length;
  const steeringBubble = steeringPending?.trim() ? (
    <SteeringPendingBubble text={steeringPending} />
  ) : null;

  const runningIndicator = isRunning ? (
    <div
      data-testid="agent-status"
      className="flex items-center gap-2 text-muted-foreground text-sm py-1"
    >
      <DotsLoadingIcon />
    </div>
  ) : null;

  return (
    <ConversationContainer className={className ?? "flex-1"}>
      <ConversationBody bodyRef={scrollContainerRef} className="h-full">
        {hasConversationContent ? (
          <div className="mx-auto w-full max-w-212 px-4 pb-12 sm:px-6">
            {blocks.map((block, index) => {
              const isLast = index === blocks.length - 1;
              const isTailStreaming = isLast && isRunning;
              const isAbandoned = abandonedBranch.isAbandoned(index);
              const changedFiles = projection.turnFilesByBlockId.get(block.id);

              const blockKey =
                block.kind === "user"
                  ? (renderKeyByMessageId?.get(block.message.id) ?? block.id)
                  : block.id;

              return (
                <div
                  key={blockKey}
                  data-abandoned={isAbandoned ? "true" : undefined}
                  className={
                    isAbandoned ? "opacity-40 transition-opacity" : undefined
                  }
                >
                  {block.kind === "cycle" ? (
                    <ReActCycleView
                      cycle={block.cycle}
                      active={isTailStreaming}
                      streamingReasoning={isTailStreaming && status.kind === "thinking"}
                    />
                  ) : (
                    <AgentMessage
                      message={block.message}
                      responseTurnNumber={
                        block.kind === "response"
                          ? block.commentTarget?.turnNumber
                          : undefined
                      }
                      responseComments={
                        block.kind === "response"
                          ? responseCommentsByMessageId?.get(block.message.id)
                          : undefined
                      }
                      responseThreads={
                        enableCommentThreads && block.kind === "response"
                          ? responseThreadsByMessageId.get(block.message.id)
                          : undefined
                      }
                      expandedResponseThreadIds={
                        enableCommentThreads && block.kind === "response"
                          ? expandedResponseThreadIds
                          : undefined
                      }
                      commentThreadStatus={
                        enableCommentThreads && block.kind === "response"
                          ? projection.commentThreadStatus
                          : undefined
                      }
                      isRunning={
                        enableCommentThreads && block.kind === "response"
                          ? isRunning
                          : undefined
                      }
                      onToggleResponseThread={
                        enableCommentThreads && block.kind === "response"
                          ? toggleResponseThread
                          : undefined
                      }
                      onSetResponseThreadExpanded={
                        enableCommentThreads && block.kind === "response"
                          ? setResponseThreadExpanded
                          : undefined
                      }
                      onResolveCommentThread={
                        enableCommentThreads && block.kind === "response"
                          ? onResolveCommentThread
                          : undefined
                      }
                      onAddCommentReply={
                        enableCommentThreads && block.kind === "response"
                          ? onAddCommentReply
                          : undefined
                      }
                      commentCount={
                        enableCommentThreads && block.kind === "user"
                          ? (commentCardsByUserMessageId.get(block.message.id)
                              ?.length ?? 0)
                          : 0
                      }
                      onEditUserMessage={onEditUserMessage}
                    />
                  )}
                  {enableCommentThreads && block.kind === "user" && (
                    <CommentThreadCards
                      userMessageId={block.message.id}
                      cards={
                        commentCardsByUserMessageId.get(block.message.id) ?? []
                      }
                      defaultOpen={block.message.id === lastCommentMessageId}
                      openOverrides={commentCardOpenOverrides}
                      onToggleCard={toggleCommentCard}
                      isCardLatestForThread={(threadId) =>
                        latestCardUserMessageIdByThreadId.get(threadId) ===
                        block.message.id
                      }
                      onShowLatestThreadCard={showLatestThreadCard}
                      threadStatusOf={projection.commentThreadStatus}
                      isRunning={isRunning}
                      onAddReply={onAddCommentReply}
                      onSetResolved={onResolveCommentThread}
                      onShowInResponse={handleShowInResponse}
                    />
                  )}
                  {changedFiles && <TurnFilesChanged files={changedFiles} />}
                </div>
              );
            })}
            {steeringBubble}
            {runningIndicator}
          </div>
        ) : (
          <>
            <ProjectOverview.Container>
              <ProjectOverview.Title>
                <CodeXml className="mr-1" strokeWidth={2} size={42} />
                <span>Coding Agent</span>
              </ProjectOverview.Title>
            </ProjectOverview.Container>
            {(runningIndicator || steeringBubble) && (
              <div className="mx-auto w-full max-w-212 px-4 sm:px-6">
                {steeringBubble}
                {runningIndicator}
              </div>
            )}
          </>
        )}
      </ConversationBody>

      {hasConversationContent > 0 && (
        <ChatNavigation
          showPrev={showPrev}
          showNext={showNext}
          showBottom={showBottom}
          showTop={showTop}
          scrollToPrev={scrollToPrev}
          scrollToNext={scrollToNext}
          scrollToBottom={scrollToBottom}
          scrollToTop={scrollToTop}
        />
      )}
    </ConversationContainer>
  );
};
