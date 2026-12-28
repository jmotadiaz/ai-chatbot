"use client";

import { useCallback, useMemo, useState } from "react";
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
import { Response } from "@/components/chat/response";

const COMPONENTS = { a: CodingAgentMarkdownAnchor };
const NO_COMMENTS: readonly ResponsePendingComment[] = [];

interface SelectedResponseAnchor extends LineRange {
  anchorEl: HTMLElement | null;
  align: CommentPopupAlign;
}

interface CommentableResponseProps {
  children: string;
  messageId: string;
  turnNumber: number;
  responseComments?: readonly ResponsePendingComment[];
}

const CommentableResponse: React.FC<CommentableResponseProps> = ({
  children,
  messageId,
  turnNumber,
  responseComments,
}) => {
  const { byMessageId, upsert, remove } = usePendingComments();
  const comments = byMessageId.get(messageId) ?? responseComments ?? NO_COMMENTS;
  const sourceLines = useMemo(() => children.split("\n"), [children]);
  const commentsByStart = useMemo(() => {
    const map = new Map<number, ResponsePendingComment>();
    for (const comment of comments) map.set(comment.startLine, comment);
    return map;
  }, [comments]);
  const commentedStartLines = useMemo(
    () => new Set(commentsByStart.keys()),
    [commentsByStart],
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
      setSelectedAnchor((current) =>
        current &&
        current.start === range.start &&
        current.end === range.end
          ? null
          : { ...range, anchorEl, align },
      );
    },
    [],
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

  return (
    <>
      <CommentableMarkdown
        content={children}
        commentedStartLines={commentedStartLines}
        selectedLine={selectedLine}
        onSelectRange={onSelectRange}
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
}

export const AgentResponse: React.FC<AgentResponseProps> = ({
  children,
  messageId,
  turnNumber,
  responseComments,
}) => {
  if (messageId !== undefined && turnNumber !== undefined) {
    return (
      <CommentableResponse
        messageId={messageId}
        turnNumber={turnNumber}
        responseComments={responseComments}
      >
        {children}
      </CommentableResponse>
    );
  }
  return <Response components={COMPONENTS}>{children}</Response>;
};
