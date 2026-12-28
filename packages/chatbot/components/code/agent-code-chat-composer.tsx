"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Pencil, X } from "lucide-react";
import type { Message } from "@ag-ui/client";
import type { ModelThinking } from "./agent-code-chat-layout";
import { CodingAgentComposer } from "./coding-agent-composer";
import { ReasoningControl } from "./reasoning-control";
import { PendingCommentsBar } from "./comments/pending-comments-bar";
import { usePendingComments } from "./comments/pending-comments-provider";
import { serializeComments } from "@/lib/features/code/pending-comments/serialize-comments";
import { ChatControl } from "@/components/chat/control";
import { AttachmentsControl } from "@/components/chat/attachments/control";
import type { UseCodingAgentResult } from "@/lib/features/code/hooks/use-coding-agent";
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

  const draftRef = useRef({ input, files, selectedSkills });
  useEffect(() => {
    draftRef.current = { input, files, selectedSkills };
  });

  const appliedEditNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!editRequest || appliedEditNonceRef.current === editRequest.nonce) {
      return;
    }
    appliedEditNonceRef.current = editRequest.nonce;
    // The current draft is parked, never discarded: cancelling the edit puts
    // it back exactly as it was.
    if (editRequest.parkCurrentDraft) {
      setParkedDraft({
        input: draftRef.current.input,
        files: draftRef.current.files,
        selectedSkills: draftRef.current.selectedSkills,
      });
    }
    setInput(editRequest.text);
    setEditBaseline(editRequest.text);
    setSelectedSkills(editRequest.skills);
    // Attachments are not restored: Pi's images were already consumed by the
    // model, so a Message Edit brings back the text and the skill chips only.
    setFiles([]);
    setAttachmentError(null);
  }, [editRequest]);

  const previousEditingMessageIdRef = useRef<string | null>(editingMessageId);
  useEffect(() => {
    if (
      previousEditingMessageIdRef.current !== null &&
      editingMessageId === null
    ) {
      // The parent ended the edit because the edited Message vanished from a
      // replaced snapshot; release the parked draft like the old parent state.
      setParkedDraft(null);
    }
    previousEditingMessageIdRef.current = editingMessageId;
  }, [editingMessageId]);

  const { discardedMessageCount: discardedCount } = useMemo(
    () => selectAbandonedBranch(projection, editingMessageId),
    [projection, editingMessageId],
  );

  const { comments: pendingComments, clear: clearComments } =
    usePendingComments();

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
    );
    if (orphanedComment) {
      setAttachmentError(
        `Response ${orphanedComment.turnNumber} is no longer available. Remove its orphaned comment before sending.`,
      );
      return;
    }
    const message = prependSkillCommands(
      serializeComments(input, pendingComments),
      selectedSkills,
    );
    if (!message && files.length === 0) return;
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
    // Held to put the composer back if the run never reached the worker: a
    // refusal before the stream exists is only known after the await.
    const submitted = {
      content: buildUserContent(message, files),
      draft: { input, files, skills: selectedSkills },
    };
    if (isRunning) {
      // Mid-turn sends never open a run, and non-text selections never
      // travel with queue operations (plain text v1): an armed skill,
      // file comment or attachment is a precise visible error with the
      // draft preserved — no worker call that would reject late (US8).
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
      const accepted = await sendMessage(submitted.content);
      if (accepted !== false) {
        setInput("");
        setFiles([]);
        setSelectedSkills([]);
        clearComments();
      }
      return;
    }
    setInput("");
    setFiles([]);
    setSelectedSkills([]);
    clearComments();
    setParkedDraft(null);
    if (branchFromMessageId) onEditEnd();
    const accepted = await sendMessage(submitted.content, { branchFromMessageId });
    if (branchFromMessageId && accepted === false) {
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
        <div role="alert" className="text-xs text-red-600 px-4 py-1">
          {error || attachmentError}
        </div>
      )}
      <CodingAgentComposer
        sessionId={sessionId}
        formClassName="bg-(--background) w-full max-w-5xl mx-auto pb-4 px-4 relative"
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
        attachments={{ files, setFiles, onPasteFiles }}
        leadingControls={
          <>
            <ReasoningControl
              level={thinkingLevel}
              levels={thinking?.levels ?? []}
              onSelect={setThinkingLevel}
              disabled={isRunning}
            />
            <AttachmentsControl
              handleFileChange={handleFileChange}
              supportedFiles={CODE_AGENT_SUPPORTED_FILES}
              disabled={isRunning}
            />
          </>
        }
        secondaryAction={
          isRunning ? (
            <ChatControl
              Icon={ArrowUp}
              onClick={handleFollowUp}
              aria-label="Queue follow-up"
              disabled={!input.trim() || hasPending}
            />
          ) : undefined
        }
        header={
          <>
            <PendingCommentsBar disabled={isRunning} />
            {editingMessageId && (
              <div
                data-testid="edit-message-banner"
                className="mb-2 flex w-full min-w-0 items-center gap-2 rounded-full border border-amber-500/25 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {"Editing message · "}
                  {discardedCount > 0
                    ? `${discardedCount} later message${discardedCount === 1 ? "" : "s"} will be discarded on send`
                    : "the session continues from here"}
                  {" · file changes already applied are not reverted"}
                </span>
                <button
                  type="button"
                  aria-label="Cancel edit"
                  title="Cancel edit (keeps your draft)"
                  onClick={handleCancelEdit}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {waitingMessageText && (
              <div className="mb-2 flex w-full min-w-0 items-center gap-2" data-testid="followup-chip">
                {/* The chip owns the pending follow-up actions (edit/discard/
                    promote) and keeps that message editable until it is sent;
                    an already-sent steering is shown as a bubble in the
                    conversation instead. */}
                <span
                  aria-label="Pending follow-up"
                  title={waitingMessageText}
                  className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden rounded-full border border-blue-500/25 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-300"
                >
                  <span className="min-w-0 flex-1 truncate">{waitingMessageText}</span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label="Edit pending follow-up"
                    title="Edit (back to textarea)"
                    onClick={() => void handleEditPending()}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-blue-700 transition-colors hover:bg-blue-500/20 dark:text-blue-300"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Discard pending follow-up"
                    title="Discard (never executes)"
                    onClick={() => void handleDiscardPending()}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-blue-700 transition-colors hover:bg-blue-500/20 dark:text-blue-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Promote to steering"
                    title="Send now as steering (next request)"
                    onClick={() => void handlePromotePending()}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-blue-700 transition-colors hover:bg-blue-500/20 dark:text-blue-300"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        }
      />
    </>
  );
};
