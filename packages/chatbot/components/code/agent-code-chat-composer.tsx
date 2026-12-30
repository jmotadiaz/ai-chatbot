"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUp, Pencil, X, type LucideIcon } from "lucide-react";
import type { Message } from "@ag-ui/client";
import type { ModelThinking } from "./agent-code-chat-layout";
import {
  CodingAgentComposer,
  type CodingAgentComposerModel,
} from "./coding-agent-composer";
import { PendingCommentsBar } from "./comments/pending-comments-bar";
import { usePendingComments } from "./comments/pending-comments-provider";
import { toOutgoingComments } from "@/lib/features/code/pending-comments/outgoing";
import { ChatControl } from "@/components/chat/control";
import { Button } from "@/components/ui/button";
import type {
  SendMessageOptions,
  UseCodingAgentResult,
} from "@/lib/features/code/hooks/use-coding-agent";
import type { SessionCapabilities } from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import { usePromptRefiner } from "@/lib/features/meta-prompt/hooks/use-prompt-refiner";
import type { RefinePromptMessage } from "@/lib/features/meta-prompt/types";
import { prependSkillCommands } from "@/lib/features/code/skill-commands";
import { findOrphanedResponseComment } from "@/lib/features/code/response-comments";
import {
  selectAbandonedBranch,
  type TranscriptProjection,
} from "@/lib/features/code/transcript-projector";
import { handleLocalFileUpload } from "@/lib/features/attachment/utils";
import type { FilePart } from "@/lib/features/attachment/types";
import { midTurnBlockReason } from "@/lib/features/code/pending-queues";
import {
  buildUserContent,
  CODE_AGENT_SUPPORTED_FILES,
  contentToDisplay,
  MAX_IMAGE_BYTES,
  MAX_TEXT_FILE_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  totalAttachmentBytes,
} from "@/lib/features/code/attachments";

const MAX_REFINE_HISTORY_MESSAGES = 10;

const toRefineHistory = (messages: Message[]): RefinePromptMessage[] =>
  messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => {
      const { text } = contentToDisplay(message.content);
      return {
        role: message.role,
        parts: text.trim() ? [{ type: "text", text }] : [],
      };
    })
    .filter((message) => (message.parts ?? []).length > 0)
    .slice(-MAX_REFINE_HISTORY_MESSAGES);

/**
 * One-shot request from `AgentCodeChat` to load a persisted user Message into
 * the composer draft. A new `nonce` is minted on every pencil click so
 * re-selecting the same Message still replays the load.
 */
export interface EditMessageRequest {
  messageId: string;
  text: string;
  skills: string[];
  nonce: number;
  /** Park the current draft only when no edit session was already open. */
  parkCurrentDraft: boolean;
}

export interface AgentCodeChatComposerProps {
  sessionId: string;
  modelId: string;
  modelThinking: ReadonlyMap<string, ModelThinking>;
  capabilities: SessionCapabilities;
  model?: CodingAgentComposerModel;
  messages: Message[];
  projection: TranscriptProjection;
  isRunning: boolean;
  isLoading: boolean;
  error: string | null;
  hasPending: boolean;
  waitingMessageText: string | null;
  editingMessageId: string | null;
  editRequest: EditMessageRequest | null;
  sendMessage: UseCodingAgentResult["sendMessage"];
  enqueueFollowUp: UseCodingAgentResult["enqueueFollowUp"];
  clearQueue: UseCodingAgentResult["clearQueue"];
  promoteToSteering: UseCodingAgentResult["promoteToSteering"];
  cancel: UseCodingAgentResult["cancel"];
  onEditEnd: () => void;
  onEditRestore: (messageId: string) => void;
}

/**
 * Draft-owning composer sibling of `AgentConversation`. Everything volatile
 * (`input`, attachment drafts, skill selections, prompt refiner and Message
 * Edit parked-draft state) lives here so typing never re-renders the chat
 * shell or the memoized transcript above it.
 */
export const AgentCodeChatComposer: React.FC<AgentCodeChatComposerProps> = ({
  sessionId,
  modelId,
  modelThinking,
  capabilities,
  model,
  messages,
  projection,
  isRunning,
  isLoading,
  error,
  hasPending,
  waitingMessageText,
  editingMessageId,
  editRequest,
  sendMessage,
  enqueueFollowUp,
  clearQueue,
  promoteToSteering,
  cancel,
  onEditEnd,
  onEditRestore,
}) => {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FilePart[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  /** Text loaded by the edit, to tell an untouched edit from a retyped one. */
  const [editBaseline, setEditBaseline] = useState("");
  const [parkedDraft, setParkedDraft] = useState<{
    input: string;
    files: FilePart[];
    selectedSkills: string[];
  } | null>(null);

  const [appliedEditNonce, setAppliedEditNonce] = useState<number | null>(null);
  const [previousEditingMessageId, setPreviousEditingMessageId] = useState<
    string | null
  >(editingMessageId);

  // Render-time state adjustments: a one-shot edit request loads the edited
  // Message into the composer, and ending an edit releases any parked draft.
  if (editRequest && appliedEditNonce !== editRequest.nonce) {
    setAppliedEditNonce(editRequest.nonce);
    // The current draft is parked, never discarded: cancelling the edit puts
    // it back exactly as it was.
    if (editRequest.parkCurrentDraft) {
      setParkedDraft({ input, files, selectedSkills });
    }
    setInput(editRequest.text);
    setEditBaseline(editRequest.text);
    setSelectedSkills(editRequest.skills);
    // Attachments are not restored: Pi's images were already consumed by the
    // model, so a Message Edit brings back the text and the skill chips only.
    setFiles([]);
    setAttachmentError(null);
  }

  if (previousEditingMessageId !== editingMessageId) {
    setPreviousEditingMessageId(editingMessageId);
    if (previousEditingMessageId !== null && editingMessageId === null) {
      // The parent ended the edit because the edited Message vanished from a
      // replaced snapshot; release the parked draft like the old parent state.
      setParkedDraft(null);
    }
  }

  const { discardedMessageCount: discardedCount } = useMemo(
    () => selectAbandonedBranch(projection, editingMessageId),
    [projection, editingMessageId],
  );
  const editedMessageHasComments = useMemo(() => {
    if (!editingMessageId) return false;
    const cards = projection.commentCardsByUserMessageId.get(editingMessageId);
    if (cards && cards.length > 0) return true;
    return projection.commentThreads.some((thread) =>
      thread.messages.some(
        (message) => message.userMessageId === editingMessageId,
      ),
    );
  }, [editingMessageId, projection]);

  const {
    comments: pendingComments,
    clear: clearComments,
    merge: mergeComments,
  } = usePendingComments();

  const refineHistory = useMemo(() => toRefineHistory(messages), [messages]);

  const { isLoadingRefinedPrompt, refinePrompt, undo, hasPreviousMessage } =
    usePromptRefiner({
      input,
      setInput,
      messages: refineHistory,
      mode: "coding-agent",
      status: isRunning ? "submitted" : undefined,
    });

  const thinking = modelThinking.get(modelId);
  const { level: thinkingLevel, setLevel: setThinkingLevel } = capabilities;

  const handleCancelEdit = useCallback(() => {
    // Text typed while the edit was open wins: cancelling must never discard
    // what the user has just written. The parked draft only comes back when
    // the composer still holds the untouched edited text.
    const untouched = input === editBaseline;
    if (untouched && parkedDraft) {
      setInput(parkedDraft.input);
      setFiles(parkedDraft.files);
      setSelectedSkills(parkedDraft.selectedSkills);
    } else if (untouched) {
      setInput("");
      setSelectedSkills([]);
    }
    setParkedDraft(null);
    onEditEnd();
  }, [input, editBaseline, parkedDraft, onEditEnd]);

  // Escape closes the edit the same way the banner button does.
  useEffect(() => {
    if (!editingMessageId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleCancelEdit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingMessageId, handleCancelEdit]);

  const handleCancel = async () => {
    const draft = await cancel().catch(() => null);
    // Abort drains the queue worker-side; the text survives as an editable
    // draft, never auto-reenqueued and never executed.
    if (draft) setInput(draft);
  };

  const uploadOptions = {
    maxImageBytes: MAX_IMAGE_BYTES,
    maxTextFileBytes: MAX_TEXT_FILE_BYTES,
    onError: setAttachmentError,
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    void handleLocalFileUpload(setFiles, e.target.files, uploadOptions);
    e.target.value = "";
  };

  const onPasteFiles = (fileList: FileList) => {
    void handleLocalFileUpload(setFiles, fileList, uploadOptions);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const orphanedComment = findOrphanedResponseComment(
      projection,
      pendingComments,
      editingMessageId,
    );
    if (orphanedComment) {
      setAttachmentError(
        `Response ${orphanedComment.turnNumber} is no longer available. Remove its orphaned comment before sending.`,
      );
      return;
    }
    // Prompt text carries only what the user typed plus leading skills;
    // comments travel structured in `forwardedProps.comments` (spec D2).
    const message = prependSkillCommands(input, selectedSkills);
    if (!message && files.length === 0 && pendingComments.length === 0) return;
    if (totalAttachmentBytes(files) > MAX_TOTAL_ATTACHMENT_BYTES) {
      setAttachmentError(
        `Attachments are too large (max ${Math.round(MAX_TOTAL_ATTACHMENT_BYTES / (1024 * 1024))}MB total)`,
      );
      return;
    }
    setAttachmentError(null);
    // Message Edit (ADR 0015): everything after the edited Message is the
    // Abandoned Branch — the run's snapshot confirms it, the hook truncates
    // optimistically first. The composer clears before the await because
    // `sendMessage` only resolves when the Turn ends.
    const branchFromMessageId = editingMessageId ?? undefined;
    const outgoingComments = toOutgoingComments(pendingComments);
    // Snapshot of the exact drafts submitted this send, so a rejection before
    // RUN_STARTED can merge them back without clobbering newer drafts.
    const submittedComments = pendingComments;
    // Held to put the composer back if the run never reached the worker: a
    // refusal before the stream exists is only known after the await.
    const submitted = {
      content: buildUserContent(message, files),
      draft: { input, files, skills: selectedSkills },
    };
    if (isRunning) {
      // Mid-turn sends never open a run, and non-text selections never
      // travel with queue operations (plain text v1): an armed skill,
      // comment or attachment is a precise visible error with the draft
      // preserved — no worker call that would reject late (US8).
      // Text-level commands stay in the text and are rejected worker-side
      // with its own precise message, surfaced verbatim in the banner.
      const blocked = midTurnBlockReason({
        skillCount: selectedSkills.length,
        commentCount: pendingComments.length,
        fileCount: files.length,
      });
      if (blocked) {
        setAttachmentError(blocked);
        return;
      }
      // The hook routes plain text through the follow-up queue and reports
      // whether the worker accepted it. Only clear the composer on
      // acceptance — a worker blip keeps the draft (error in the banner,
      // text preserved) instead of losing it. The follow-up button
      // (handleFollowUp) already works this way.
      const { accepted } = await sendMessage(submitted.content);
      if (accepted !== false) {
        setInput("");
        setFiles([]);
        setSelectedSkills([]);
      }
      return;
    }
    setInput("");
    setFiles([]);
    setSelectedSkills([]);
    clearComments();
    setParkedDraft(null);
    if (branchFromMessageId) onEditEnd();
    const options: SendMessageOptions = {};
    if (branchFromMessageId) options.branchFromMessageId = branchFromMessageId;
    if (outgoingComments.length > 0) options.comments = outgoingComments;
    const result = await sendMessage(submitted.content, options);
    if (result.rejectedBeforeStart) {
      // The worker refused before RUN_STARTED: nothing was persisted, so the
      // rejected comments return to PendingCommentsStore merged with any
      // newer drafts created meanwhile. Failures after RUN_STARTED never
      // restore comments (the Worker may already own them).
      mergeComments(submittedComments);
    }
    if (branchFromMessageId && result.accepted === false) {
      // The worker refused the rewind before any stream existed (a session it
      // is still running, ADR 0016 §2). The hook has already put the transcript
      // back, so the edit returns to the composer exactly as it was submitted —
      // the banner explains why, and the user retries or cancels instead of
      // retyping the message that is still on screen.
      setInput(submitted.draft.input);
      setSelectedSkills(submitted.draft.skills);
      setFiles(submitted.draft.files);
      onEditRestore(branchFromMessageId);
    }
  };

  const handleFollowUp = async () => {
    const text = input.trim();
    if (!text || !isRunning) return;
    // Same guard as submit: armed skills/comments/files are a visible
    // error, never a silent enqueue of the bare text (US8).
    const blocked = midTurnBlockReason({
      skillCount: selectedSkills.length,
      commentCount: pendingComments.length,
      fileCount: files.length,
    });
    if (blocked) {
      setAttachmentError(blocked);
      return;
    }
    try {
      await enqueueFollowUp(text);
      // Only clear on success: a network blip keeps the text as a draft
      // and the hook surfaces the error in the banner above.
      setInput("");
    } catch {
      // Error already stored in hook state; preserve the draft.
    }
  };

  const handleEditPending = async () => {
    const text = waitingMessageText;
    if (!text) return;
    try {
      // The chip only ever shows the queued follow-up message, and with one
      // pending message at a time that is the only armed queue.
      await clearQueue();
      // Back to the textarea as a draft, never auto-reenqueued: the user
      // confirms with one more explicit send.
      setInput(text);
    } catch {
      // Error already stored in hook state; the chip stays armed.
    }
  };

  const handleDiscardPending = async () => {
    try {
      await clearQueue();
    } catch {
      // Error already stored in hook state; the chip stays armed.
    }
  };

  const handlePromotePending = async () => {
    const text = waitingMessageText;
    if (!text) return;
    try {
      await promoteToSteering(text);
    } catch {
      // Error already stored in hook state; the chip stays armed.
    }
  };

  // No model yet means the session's model is still being fetched from the
  // worker (picker shows a skeleton): sending must wait for it too.
  const inputIsLoading = isRunning || isLoading || !modelId;

  return (
    <>
      {(error || attachmentError) && (
        <div role="alert" className="mx-auto w-full max-w-212 px-4 py-1 text-sm text-red-600 sm:px-6 dark:text-red-400">
          {error || attachmentError}
        </div>
      )}
      <CodingAgentComposer
        sessionId={sessionId}
        formClassName="bg-(--background) w-full max-w-212 mx-auto px-3 pt-2 pb-3 sm:px-6 sm:pb-4 relative"
        model={model && { ...model, disabled: isRunning }}
        draft={{
          input,
          setInput,
          selectedSkills,
          setSelectedSkills,
          disabled: hasPending,
          skillsDisabled: isRunning,
        }}
        capabilities={capabilities}
        refiner={{
          isLoading: isLoadingRefinedPrompt,
          hasPreviousMessage,
          onRefine: refinePrompt,
          onUndo: undo,
        }}
        submit={{
          onSubmit: handleSubmit,
          isLoading: inputIsLoading,
          disabled: hasPending,
          hasContent: pendingComments.length > 0,
          onCancel: isRunning ? () => void handleCancel() : undefined,
        }}
        attachments={{
          files,
          setFiles,
          onPasteFiles,
          supportedFiles: CODE_AGENT_SUPPORTED_FILES,
          onFileChange: handleFileChange,
        }}
        reasoning={{
          level: thinkingLevel,
          levels: thinking?.levels ?? [],
          onSelect: setThinkingLevel,
        }}
        secondaryAction={
          isRunning ? (
            <ChatControl
              Icon={ArrowUp}
              variant="solid"
              onClick={handleFollowUp}
              aria-label="Queue follow-up"
              disabled={!input.trim() || hasPending}
            />
          ) : undefined
        }
        header={
          <>
            {editingMessageId && (
              <div
                data-testid="edit-message-banner"
                className="flex min-w-0 items-center gap-2 border-b border-border py-1 pr-2 pl-4 text-sm"
              >
                <span className="shrink-0 font-medium text-amber-700 dark:text-amber-300">
                  Editing message
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {discardedCount > 0
                    ? `${discardedCount} later message${discardedCount === 1 ? "" : "s"} will be discarded on send`
                    : "the session continues from here"}
                  {" · file changes already applied are not reverted"}
                  {editedMessageHasComments && (
                    <span data-testid="edit-comments-warning">
                      {" · This message's comment threads are not restored in the composer and will be discarded if you send this edit."}
                    </span>
                  )}
                </span>
                <CardAction
                  label="Cancel edit"
                  title="Cancel edit (keeps your draft)"
                  onClick={handleCancelEdit}
                  Icon={X}
                />
              </div>
            )}
            {waitingMessageText && (
              // The chip owns the pending follow-up actions (edit/discard/
              // promote) and keeps that message editable until it is sent; an
              // already-sent steering is shown as a bubble in the conversation
              // instead.
              <div
                data-testid="followup-chip"
                className="flex min-w-0 items-center gap-2 border-b border-border py-1 pr-2 pl-4 text-sm"
              >
                <span className="shrink-0 font-medium text-blue-700 dark:text-blue-300">
                  Queued
                </span>
                <span
                  aria-label="Pending follow-up"
                  title={waitingMessageText}
                  className="min-w-0 flex-1 truncate"
                >
                  {waitingMessageText}
                </span>
                <div className="flex shrink-0 items-center">
                  <CardAction
                    label="Edit pending follow-up"
                    title="Edit (back to textarea)"
                    onClick={() => void handleEditPending()}
                    Icon={Pencil}
                  />
                  <CardAction
                    label="Discard pending follow-up"
                    title="Discard (never executes)"
                    onClick={() => void handleDiscardPending()}
                    Icon={X}
                  />
                  <CardAction
                    label="Promote to steering"
                    title="Send now as steering (next request)"
                    onClick={() => void handlePromotePending()}
                    Icon={ArrowUp}
                  />
                </div>
              </div>
            )}
            <PendingCommentsBar />
          </>
        }
      />
    </>
  );
};

interface CardActionProps {
  label: string;
  title: string;
  onClick: () => void;
  Icon: LucideIcon;
}

const CardAction: React.FC<CardActionProps> = ({
  label,
  title,
  onClick,
  Icon,
}) => (
  <Button
    variant="icon"
    size="icon"
    type="button"
    aria-label={label}
    title={title}
    onClick={onClick}
    className="size-8"
  >
    <Icon className="size-4" />
  </Button>
);
