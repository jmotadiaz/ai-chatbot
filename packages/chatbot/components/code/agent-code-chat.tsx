"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommentThread } from "coding-agent/protocol";
import type { ModelThinking } from "./agent-code-chat-layout";
import { AgentConversation } from "./agent-conversation";
import {
  AgentCodeChatComposer,
  type EditMessageRequest,
} from "./agent-code-chat-composer";
import type { CodingAgentComposerModel } from "./coding-agent-composer";
import { usePendingComments } from "./comments/pending-comments-provider";
import { useCodingAgent } from "@/lib/features/code/hooks/use-coding-agent";
import type { SessionSnapshot } from "@/lib/features/code/types";
import {
  IDLE_SESSION_CAPABILITIES,
  type SessionCapabilities,
} from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import { parseLeadingSkillCommands } from "@/lib/features/code/skill-commands";
import { contentToDisplay } from "@/lib/features/code/attachments";
import { firstQueueText, pendingQueuesOf } from "@/lib/features/code/pending-queues";
import { labelFromFirstPrompt } from "@/lib/features/code/session-title";
import { responseTurnNumberForMessage } from "@/lib/features/code/response-comments";
import { cn } from "@/lib/utils/helpers";

export interface AgentCodeChatProps {
  project: string;
  sessionId: string;
  modelId: string;
  modelThinking: ReadonlyMap<string, ModelThinking>;
  /** What the server render resolved; each null field falls back to CSR. */
  initialSnapshot?: SessionSnapshot | null;
  /**
   * The session's metadata (model, reasoning level, skills, prompts), owned
   * by the layout's one capabilities hook and shared with every consumer —
   * one request serves them all.
   */
  capabilities?: SessionCapabilities;
  /** Model picker of the composer; the composer itself locks it mid-turn. */
  model?: CodingAgentComposerModel;
  /** Names a session that has no stored label yet, for the page header. */
  onFirstPrompt?: (label: string) => void;
  /** A turn got its first answer or ended: the stored session has changed. */
  onSessionActivity?: () => void;
}

export const AgentCodeChat: React.FC<AgentCodeChatProps> = ({
  project,
  sessionId,
  modelId,
  modelThinking,
  initialSnapshot,
  capabilities = IDLE_SESSION_CAPABILITIES,
  model,
  onFirstPrompt,
  onSessionActivity,
}) => {
  /**
   * Message Edit (ADR 0015): id of the user Message loaded into the composer.
   * The rewind only happens on submit; cancelling restores the parked draft.
   * The draft itself lives in `AgentCodeChatComposer`; this parent only keeps
   * the transcript-facing edit state and the one-shot load request.
   */
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editRequest, setEditRequest] = useState<EditMessageRequest | null>(
    null,
  );
  const editRequestNonceRef = useRef(0);

  const { level: thinkingLevel } = capabilities;
  const {
    messages,
    projection,
    renderKeyByMessageId,
    isRunning,
    isLoading,
    sendMessage,
    setCommentThreadResolved,
    pendingQueues,
    enqueueFollowUp,
    clearQueue,
    promoteToSteering,
    status,
    error,
    cancel,
  } = useCodingAgent({
    project,
    sessionId,
    modelId,
    thinkingLevel,
    initialSnapshot,
  });

  // Exclusive dispatch. The worker keeps one pending message at a time
  // (promote is clear-then-enqueue), so each queue owns a different surface
  // and they never coexist: `followUp` is the armed-but-unsent Pending
  // Message, editable/discardable/promotable from the chip above the
  // textarea; `steering` is already sent, so it lives read-only in the
  // transcript as a bubble until the model receives it. Both are derived
  // from the same raw queues — the worker's queues are the only source of
  // truth, and delivery is empty `queue_update`s, so no transition state
  // (and no chip-in-between) is needed.
  //
  // Normalized once up front: the hook always hands over owned queues, but
  // an older payload must never turn a missing field into a throw here.
  const queues = pendingQueuesOf(pendingQueues);
  const steeringPending = firstQueueText(queues.steering);
  const waitingMessageText = firstQueueText(queues.followUp);

  // Guards. `hasPending` (EITHER queue armed) locks the whole composer down
  // to chip-plus-cancel — with steering armed the transcript bubble is the
  // visible signal of that lock; `isRunning` (active turn) locks the
  // turn-scoped config and non-text sources, which only apply next turn.
  const hasPending = steeringPending !== null || waitingMessageText !== null;

  const { byMessageId, upsert } = usePendingComments();

  const projectionRef = useRef(projection);
  useEffect(() => {
    projectionRef.current = projection;
  });

  const editContextRef = useRef({
    isRunning,
    hasPending,
    isLoading,
    messages,
    editingMessageId,
  });
  useEffect(() => {
    editContextRef.current = {
      isRunning,
      hasPending,
      isLoading,
      messages,
      editingMessageId,
    };
  });

  // Message Edit (ADR 0015). The transcript is the source of the text, so a
  // failed submit loses nothing: the Message is still there to pick up again.
  // Stable across draft keystrokes: it never reads the composer state.
  const handleEditMessage = useCallback((messageId: string) => {
    // Only an idle session can rewind: the composer is locked while a Turn or
    // a queue is armed, and the worker refuses to branch mid-turn.
    const current = editContextRef.current;
    if (current.isRunning || current.hasPending || current.isLoading) return;
    const target = current.messages.find(
      (message) => message.id === messageId,
    );
    if (!target) return;
    const { text } = contentToDisplay(target.content);
    const parsed = parseLeadingSkillCommands(text);
    const parkCurrentDraft = current.editingMessageId === null;
    setEditingMessageId(messageId);
    setEditRequest({
      messageId,
      text: parsed.text,
      skills: parsed.skills,
      nonce: ++editRequestNonceRef.current,
      parkCurrentDraft,
    });
  }, []);

  const handleEditEnd = useCallback(() => {
    setEditingMessageId(null);
    setEditRequest(null);
  }, []);

  const handleEditRestore = useCallback((messageId: string) => {
    setEditingMessageId(messageId);
    setEditRequest(null);
  }, []);

  // The edited Message can vanish from the transcript when a snapshot replaces
  // the list (a rejected rewind re-syncs it from the worker): drop the edit
  // instead of leaving the composer bound to a message that no longer exists.
  useEffect(() => {
    if (!editingMessageId) return;
    if (!messages.some((message) => message.id === editingMessageId)) {
      handleEditEnd();
    }
  }, [editingMessageId, messages, handleEditEnd]);

  const firstPromptLabel = useMemo(() => {
    const first = messages.find((message) => message.role === "user");
    if (!first) return undefined;
    const promptText = contentToDisplay(first.content).text;
    if (promptText.trim()) {
      return labelFromFirstPrompt(promptText);
    }
    // Prompt-less comment send (spec D2/D8): parity with the Bridge, which
    // labels the session from the first comment of the first Turn.
    for (const thread of projection.commentThreads) {
      const message = thread.messages.find(
        (entry) =>
          entry.author === "user" &&
          entry.userMessageId === first.id &&
          entry.text.trim().length > 0,
      );
      if (message) {
        const label = labelFromFirstPrompt(message.text);
        if (label) return label;
      }
    }
    for (const thread of projection.commentThreads) {
      const message = thread.messages.find(
        (entry) => entry.author === "user" && entry.text.trim().length > 0,
      );
      if (message) {
        const label = labelFromFirstPrompt(message.text);
        if (label) return label;
      }
    }
    return undefined;
  }, [messages, projection.commentThreads]);
  useEffect(() => {
    if (firstPromptLabel) onFirstPrompt?.(firstPromptLabel);
  }, [firstPromptLabel, onFirstPrompt]);

  // A short answer can start and end within one render, so "idle" has to be
  // reported from "sent" too, not only from "answering".
  const waitingForAnswer = messages.at(-1)?.role === "user";
  const turnPhase = !isRunning
    ? "idle"
    : waitingForAnswer
      ? "sent"
      : "answering";
  const turnPhaseRef = useRef(turnPhase);
  useEffect(() => {
    if (turnPhaseRef.current === turnPhase) return;
    turnPhaseRef.current = turnPhase;
    if (turnPhase !== "sent") onSessionActivity?.();
  }, [turnPhase, onSessionActivity]);

  const handleAddCommentReply = useCallback(
    (thread: CommentThread, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const base = {
        id: crypto.randomUUID(),
        threadId: thread.id,
        startLine: thread.anchor.startLine,
        endLine: thread.anchor.endLine,
        lineText: thread.anchor.excerpt,
        text: trimmed,
        createdAt: Date.now(),
      };
      if (thread.anchor.kind === "file") {
        upsert({ ...base, kind: "file", file: thread.anchor.path });
        return;
      }
      upsert({
        ...base,
        kind: "response",
        messageId: thread.anchor.messageId,
        turnNumber: responseTurnNumberForMessage(
          projectionRef.current,
          thread.anchor.messageId,
        ),
      });
    },
    [upsert],
  );

  const hasConversation = projection.blocks.length > 0;

  return (
    <div
      data-testid="chat-container"
      className={cn(
        "flex flex-col relative pt-14",
        hasConversation ? "h-full" : "gap-10",
      )}
    >
      <AgentConversation
        projection={projection}
        className={hasConversation ? "flex-1" : "pt-4"}
        renderKeyByMessageId={renderKeyByMessageId}
        isRunning={isRunning}
        status={status}
        steeringPending={steeringPending}
        responseCommentsByMessageId={byMessageId}
        editingMessageId={editingMessageId}
        onEditUserMessage={
          isRunning || isLoading || hasPending ? undefined : handleEditMessage
        }
        enableCommentThreads
        onAddCommentReply={handleAddCommentReply}
        onResolveCommentThread={setCommentThreadResolved}
      />
      <AgentCodeChatComposer
        sessionId={sessionId}
        modelId={modelId}
        modelThinking={modelThinking}
        capabilities={capabilities}
        model={model}
        messages={messages}
        projection={projection}
        isRunning={isRunning}
        isLoading={isLoading}
        error={error}
        hasPending={hasPending}
        waitingMessageText={waitingMessageText}
        editingMessageId={editingMessageId}
        editRequest={editRequest}
        sendMessage={sendMessage}
        enqueueFollowUp={enqueueFollowUp}
        clearQueue={clearQueue}
        promoteToSteering={promoteToSteering}
        cancel={cancel}
        onEditEnd={handleEditEnd}
        onEditRestore={handleEditRestore}
      />
    </div>
  );
};
