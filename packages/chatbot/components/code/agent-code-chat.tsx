"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowUp, Pencil, Undo, WandSparkles, X } from "lucide-react";
import type { PromptSummary } from "coding-agent/client";
import type { Message } from "@ag-ui/client";
import type { ModelThinking } from "./agent-code-chat-layout";
import { AgentConversation } from "./agent-conversation";
import { SkillChip } from "./skill-chip";
import { SkillsControl } from "./skills-control";
import { ReasoningControl } from "./reasoning-control";
import { useFileBrowser } from "./file-browser/file-browser-provider";
import { PendingCommentsBar } from "./file-browser/pending-comments-bar";
import { serializeComments } from "./file-browser/serialize-comments";
import { PromptFormModal } from "./prompt-form-modal";
import { Textarea } from "@/components/chat/textarea";
import { ChatControl } from "@/components/chat/control";
import { AttachmentsControl } from "@/components/chat/attachments/control";
import { useCodingAgent } from "@/lib/features/code/hooks/use-coding-agent";
import type { SessionSnapshot } from "@/lib/features/code/types";
import {
  IDLE_SESSION_CAPABILITIES,
  type SessionCapabilities,
} from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import { usePromptRefiner } from "@/lib/features/meta-prompt/hooks/use-prompt-refiner";
import type { RefinePromptMessage } from "@/lib/features/meta-prompt/types";
import { prependSkillCommands, parseLeadingSkillCommands } from "@/lib/features/code/skill-commands";
import { findOrphanedResponseComment } from "@/lib/features/code/response-comments";
import { handleLocalFileUpload } from "@/lib/features/attachment/utils";
import type { FilePart } from "@/lib/features/attachment/types";
import {
  firstQueueText,
  midTurnBlockReason,
  pendingQueuesOf,
} from "@/lib/features/code/pending-queues";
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
  /**
   * The model picker lives in the layout header, outside this component, so
   * the running state travels up for its mid-turn lock.
   */
  onTurnRunningChange?: (running: boolean) => void;
}

export const AgentCodeChat: React.FC<AgentCodeChatProps> = ({
  project,
  sessionId,
  modelId,
  modelThinking,
  initialSnapshot,
  capabilities = IDLE_SESSION_CAPABILITIES,
  onTurnRunningChange,
}) => {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FilePart[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  /**
   * Message Edit (ADR 0015): id of the user Message loaded into the composer.
   * The rewind only happens on submit; cancelling restores the parked draft.
   */
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  /** Text loaded by the edit, to tell an untouched edit from a retyped one. */
  const [editBaseline, setEditBaseline] = useState("");
  const [parkedDraft, setParkedDraft] = useState<{
    input: string;
    files: FilePart[];
    selectedSkills: string[];
  } | null>(null);
  const thinking = modelThinking.get(modelId);
  const {
    level: thinkingLevel,
    setLevel: setThinkingLevel,
    skills,
    isLoadingSkills,
    skillsError,
    prompts,
    sessions,
    isLoadingPrompts,
    promptsError,
  } = capabilities;
  const {
    messages,
    items,
    renderKeyByMessageId,
    turnFiles,
    isRunning,
    isLoading,
    sendMessage,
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
  // and they never coexist: `followUp` is the armed-but-unsent Mensaje en
  // Espera, editable/discardable/promotable from the chip above the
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

  const handleCancel = async () => {
    const draft = await cancel().catch(() => null);
    // Abort drains the queue worker-side; the text survives as an editable
    // draft, never auto-reenqueued and never executed.
    if (draft) setInput(draft);
  };

  // Message Edit (ADR 0015). The transcript is the source of the text, so a
  // failed submit loses nothing: the Message is still there to pick up again.
  const editedIndex = editingMessageId
    ? items.findIndex((item) => item.message.id === editingMessageId)
    : -1;
  const discardedCount = editedIndex >= 0 ? items.length - editedIndex - 1 : 0;

  const handleEditMessage = (messageId: string) => {
    // Only an idle session can rewind: the composer is locked while a Turn or
    // a queue is armed, and the worker refuses to branch mid-turn.
    if (isRunning || hasPending || isLoading) return;
    const target = messages.find((message) => message.id === messageId);
    if (!target) return;
    const { text } = contentToDisplay(target.content);
    const parsed = parseLeadingSkillCommands(text);
    // The current draft is parked, never discarded: cancelling the edit puts
    // it back exactly as it was.
    if (!editingMessageId) {
      setParkedDraft({ input, files, selectedSkills });
    }
    setEditingMessageId(messageId);
    setInput(parsed.text);
    setEditBaseline(parsed.text);
    setSelectedSkills(parsed.skills);
    // Attachments are not restored: Pi's images were already consumed by the
    // model, so a Message Edit brings back the text and the skill chips only.
    setFiles([]);
    setAttachmentError(null);
  };

  const handleCancelEdit = () => {
    setEditingMessageId(null);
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
  };

  // Escape closes the edit the same way the banner button does.
  useEffect(() => {
    if (!editingMessageId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleCancelEdit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // The edited Message can vanish from the transcript when a snapshot replaces
  // the list (a rejected rewind re-syncs it from the worker): drop the edit
  // instead of leaving the composer bound to a message that no longer exists.
  useEffect(() => {
    if (!editingMessageId) return;
    if (!messages.some((message) => message.id === editingMessageId)) {
      setEditingMessageId(null);
      setParkedDraft(null);
    }
  }, [editingMessageId, messages]);

  useEffect(() => {
    onTurnRunningChange?.(isRunning);
  }, [isRunning, onTurnRunningChange]);

  const { state: fileBrowserState, actions: fileBrowserActions } =
    useFileBrowser();
  const pendingComments = fileBrowserState.pendingComments;

  const [promptModal, setPromptModal] = useState<PromptSummary | null>(null);
  // Opening of the skills/prompts dropdown, governed by the parent so the
  // modal flow can close it when inserting the text (not on cancel).
  const [promptDropdownOpen, setPromptDropdownOpen] = useState(false);

  const refineHistory = useMemo(() => toRefineHistory(messages), [messages]);

  const { isLoadingRefinedPrompt, refinePrompt, undo, hasPreviousMessage } =
    usePromptRefiner({
      input,
      setInput,
      messages: refineHistory,
      mode: "coding-agent",
      status: isRunning ? "submitted" : undefined,
    });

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

  const handlePromptSelect = (promptName: string) => {
    const prompt = prompts.find((p) => p.name === promptName);
    if (prompt) setPromptModal(prompt);
  };

  const handlePromptInsert = (text: string) => {
    setInput((prev) => (prev ? `${prev}\n\n${text}` : text));
    setPromptModal(null);
    // Inserting replaces the selector: the dropdown closes. On cancel the
    // modal stays open so another prompt can be picked.
    setPromptDropdownOpen(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const orphanedComment = findOrphanedResponseComment(items, pendingComments);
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
        fileBrowserActions.clearComments();
      }
      return;
    }
    setInput("");
    setFiles([]);
    setSelectedSkills([]);
    fileBrowserActions.clearComments();
    setEditingMessageId(null);
    setParkedDraft(null);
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
      setEditingMessageId(branchFromMessageId);
      setParkedDraft(null);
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
  const toggleSkill = (name: string) => {
    setSelectedSkills((current) =>
      current.includes(name)
        ? current.filter((skill) => skill !== name)
        : [...current, name],
    );
  };

  return (
    <div
      data-testid="chat-container"
      className="flex flex-col relative h-full pt-16"
    >
      <AgentConversation
        items={items}
        renderKeyByMessageId={renderKeyByMessageId}
        isRunning={isRunning}
        status={status}
        turnFiles={turnFiles}
        steeringPending={steeringPending}
        pendingComments={pendingComments}
        editingMessageId={editingMessageId}
        onEditUserMessage={
          isRunning || isLoading || hasPending ? undefined : handleEditMessage
        }
      />
      {(error || attachmentError) && (
        <div role="alert" className="text-xs text-red-600 px-4 py-1">
          {error || attachmentError}
        </div>
      )}
      <form
        onSubmit={handleSubmit}
        className="bg-(--background) w-full max-w-5xl mx-auto pb-4 px-4 relative"
      >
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
        <div className="relative w-full">
          <Textarea
            onChangeInput={setInput}
            input={input}
            isLoading={inputIsLoading}
            isLoadingRefinedPrompt={isLoadingRefinedPrompt}
            placeholder="Ask the coding agent..."
            onPasteFiles={onPasteFiles}
            files={files}
            setFiles={setFiles}
            disabled={hasPending}
            leadingContent={
              selectedSkills.length > 0 ? (
                <div
                  className="flex flex-wrap gap-2 px-4 pt-3"
                  aria-label="Selected skills"
                >
                  {selectedSkills.map((skill) => (
                    <SkillChip
                      key={skill}
                      name={skill}
                      onRemove={isRunning ? undefined : () => toggleSkill(skill)}
                    />
                  ))}
                </div>
              ) : undefined
            }
          />
          <div className="absolute left-3 bottom-2 flex items-center space-x-2">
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
            <SkillsControl
              skills={skills}
              selectedSkills={selectedSkills}
              onToggle={toggleSkill}
              isLoading={isLoadingSkills}
              error={skillsError}
              prompts={prompts}
              isLoadingPrompts={isLoadingPrompts}
              promptsError={promptsError}
              onPromptSelect={handlePromptSelect}
              open={promptDropdownOpen}
              onOpenChange={setPromptDropdownOpen}
              disabled={isRunning}
            />
          </div>
          <div className="absolute right-3 bottom-2 flex items-center space-x-2">
            {hasPreviousMessage && (
              <ChatControl
                Icon={Undo}
                onClick={undo}
                aria-label="Undo refined prompt"
                disabled={hasPending}
              />
            )}
            <ChatControl
              Icon={WandSparkles}
              onClick={refinePrompt}
              disabled={!input.trim() || hasPending}
              isLoading={isLoadingRefinedPrompt}
              aria-label="Refine prompt"
            />
            {isRunning && (
              <ChatControl
                Icon={ArrowUp}
                onClick={handleFollowUp}
                aria-label="Queue follow-up"
                disabled={!input.trim() || hasPending}
              />
            )}
            <ChatControl
              Icon={ArrowUp}
              type="submit"
              aria-label="Send message"
              disabled={
                (!input.trim() &&
                  pendingComments.length === 0 &&
                  files.length === 0 &&
                  selectedSkills.length === 0) ||
                inputIsLoading ||
                hasPending
              }
              isLoading={inputIsLoading}
              // Only a running turn can be cancelled; while the session or
              // model is still loading the spinner stays inert. With a
              // queue armed (chip or steering bubble) the spinner is the
              // surviving cancel: ChatControl
              // ignores `disabled` in loading mode, so abort stays alive
              // while the rest of the composer locks. Abort drains the
              // queue worker-side and the text returns as a draft.
              onLoadingClick={isRunning ? () => void handleCancel() : undefined}
            />
          </div>
        </div>
      </form>
      {promptModal && (
        <PromptFormModal
          prompt={promptModal}
          sessionId={sessionId}
          sessions={sessions}
          open={!!promptModal}
          onClose={() => setPromptModal(null)}
          onInsert={handlePromptInsert}
        />
      )}
    </div>
  );
};
