"use client";

import * as React from "react";
import { memo } from "react";
import type { Message } from "@ag-ui/client";
import type { CommentThread } from "coding-agent/protocol";
import { AgentResponse } from "./agent-response";
import type { CommentThreadStatus } from "@/lib/features/code/transcript-projector";
import type { ResponsePendingComment } from "@/lib/features/code/pending-comments/types";
import { UserMessage } from "@/components/chat/user-message";
import { contentToDisplay } from "@/lib/features/code/attachments";
import { parseLeadingSkillCommands } from "@/lib/features/code/skill-commands";

export interface AgentMessageProps {
  message: Message;
  responseTurnNumber?: number;
  responseComments?: readonly ResponsePendingComment[];
  responseThreads?: readonly CommentThread[];
  expandedResponseThreadIds?: ReadonlySet<string>;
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
  /** Cards attached to a prompt-less user message (compact header count). */
  commentCount?: number;
  /** Message Edit: present only in the editable Coding Agent transcript. */
  onEditUserMessage?: (messageId: string) => void;
}

function responseThreadsEqual(
  previous: readonly CommentThread[] | undefined,
  next: readonly CommentThread[] | undefined,
): boolean {
  if (previous === next) return true;
  const previousLength = previous?.length ?? 0;
  const nextLength = next?.length ?? 0;
  if (previousLength !== nextLength) return false;
  if (previousLength === 0) return true;
  return previous!.every((thread, index) => thread === next![index]);
}

function stringArraysEqual(
  previous: readonly string[] | undefined,
  next: readonly string[] | undefined,
): boolean {
  if (previous === next) return true;
  const previousLength = previous?.length ?? 0;
  const nextLength = next?.length ?? 0;
  if (previousLength !== nextLength) return false;
  for (let index = 0; index < previousLength; index += 1) {
    if (previous![index] !== next![index]) return false;
  }
  return true;
}

function setsEqual(
  previous: ReadonlySet<string> | undefined,
  next: ReadonlySet<string> | undefined,
): boolean {
  if (previous === next) return true;
  const previousSize = previous?.size ?? 0;
  const nextSize = next?.size ?? 0;
  if (previousSize !== nextSize) return false;
  if (previousSize === 0) return true;
  for (const value of previous!) {
    if (!next!.has(value)) return false;
  }
  return true;
}

function responseCommentsEqual(
  previous: readonly ResponsePendingComment[] | undefined,
  next: readonly ResponsePendingComment[] | undefined,
): boolean {
  if (previous === next) return true;
  const previousLength = previous?.length ?? 0;
  const nextLength = next?.length ?? 0;
  if (previousLength !== nextLength) return false;
  if (previousLength === 0) return true;
  return previous!.every((comment, index) => {
    const other = next![index];
    return (
      comment.id === other?.id &&
      comment.messageId === other.messageId &&
      comment.turnNumber === other.turnNumber &&
      comment.startLine === other.startLine &&
      comment.endLine === other.endLine &&
      comment.lineText === other.lineText &&
      comment.text === other.text &&
      comment.createdAt === other.createdAt
    );
  });
}

const areEqual = (prevProps: AgentMessageProps, nextProps: AgentMessageProps) => {
  if (
    prevProps.responseTurnNumber !== nextProps.responseTurnNumber ||
    prevProps.commentCount !== nextProps.commentCount ||
    prevProps.onEditUserMessage !== nextProps.onEditUserMessage ||
    prevProps.commentThreadStatus !== nextProps.commentThreadStatus ||
    !stringArraysEqual(
      prevProps.activeTurnThreadIds,
      nextProps.activeTurnThreadIds,
    ) ||
    prevProps.isRunning !== nextProps.isRunning ||
    prevProps.onToggleResponseThread !== nextProps.onToggleResponseThread ||
    prevProps.onSetResponseThreadExpanded !==
      nextProps.onSetResponseThreadExpanded ||
    prevProps.onResolveCommentThread !== nextProps.onResolveCommentThread ||
    prevProps.onAddCommentReply !== nextProps.onAddCommentReply ||
    !setsEqual(
      prevProps.expandedResponseThreadIds,
      nextProps.expandedResponseThreadIds,
    ) ||
    !responseThreadsEqual(
      prevProps.responseThreads,
      nextProps.responseThreads,
    ) ||
    !responseCommentsEqual(
      prevProps.responseComments,
      nextProps.responseComments,
    )
  ) {
    return false;
  }

  const prevMsg = prevProps.message;
  const nextMsg = nextProps.message;

  return (
    prevMsg.id === nextMsg.id &&
    prevMsg.role === nextMsg.role &&
    prevMsg.content === nextMsg.content
  );
};

/**
 * One user Message or one assistant response of the transcript. Reasoning and
 * tool calls are not rendered here: they belong to a ReAct Cycle
 * (`ReActCycleView`), which is what the transcript orders around the responses.
 */
export const AgentMessage: React.FC<AgentMessageProps> = memo(
  ({
    message,
    responseTurnNumber,
    responseComments,
    responseThreads,
    expandedResponseThreadIds,
    activeTurnThreadIds,
    commentThreadStatus,
    isRunning,
    onToggleResponseThread,
    onSetResponseThreadExpanded,
    onResolveCommentThread,
    onAddCommentReply,
    commentCount = 0,
    onEditUserMessage,
  }) => {
    if (message.role === "user") {
      const { text, files } = contentToDisplay(message.content);
      const parsed = parseLeadingSkillCommands(text);
      return (
        <div data-role="user" data-message-id={message.id}>
          <UserMessage
            text={parsed.text}
            skills={parsed.skills}
            files={files}
            messageId={message.id}
            commentCount={commentCount}
            onEdit={
              onEditUserMessage
                ? () => onEditUserMessage(message.id)
                : undefined
            }
          />
        </div>
      );
    }

    if (message.role !== "assistant") return null;

    const text = typeof message.content === "string" ? message.content : "";
    if (!text) return null;

    return (
      <div
        data-role="assistant"
        data-message-id={message.id}
        className="mb-4 data-[highlighted=true]:rounded-lg data-[highlighted=true]:ring-2 data-[highlighted=true]:ring-amber-400"
      >
        <div className="max-w-full">
          <AgentResponse
            messageId={responseTurnNumber === undefined ? undefined : message.id}
            turnNumber={responseTurnNumber}
            responseComments={responseComments}
            responseThreads={responseThreads}
            expandedThreadIds={expandedResponseThreadIds}
            activeTurnThreadIds={activeTurnThreadIds}
            commentThreadStatus={commentThreadStatus}
            isRunning={isRunning}
            onToggleResponseThread={onToggleResponseThread}
            onSetResponseThreadExpanded={onSetResponseThreadExpanded}
            onResolveCommentThread={onResolveCommentThread}
            onAddCommentReply={onAddCommentReply}
          >
            {text}
          </AgentResponse>
        </div>
      </div>
    );
  },
  areEqual,
);

AgentMessage.displayName = "AgentMessage";
