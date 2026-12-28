"use client";

import { useState } from "react";
import { ArrowUp, Undo, WandSparkles } from "lucide-react";
import type { PromptSummary, SessionSummary } from "coding-agent/client";
import { SkillChip } from "./skill-chip";
import { SkillsControl, type CodingAgentSkill } from "./skills-control";
import { PromptFormModal } from "./prompt-form-modal";
import { Textarea } from "@/components/chat/textarea";
import { ChatControl } from "@/components/chat/control";
import type { FilePart } from "@/lib/features/attachment/types";

export interface CodingAgentComposerDraft {
  input: string;
  setInput: (value: string) => void;
  selectedSkills: string[];
  setSelectedSkills: React.Dispatch<React.SetStateAction<string[]>>;
  /** Locks the draft (textarea and refiner) — e.g. a pending queue owns it. */
  disabled?: boolean;
  /** Locks skill selection and chip removal — e.g. mid-turn. */
  skillsDisabled?: boolean;
}

export interface CodingAgentComposerCapabilities {
  skills: CodingAgentSkill[];
  isLoadingSkills: boolean;
  skillsError: string | null;
  prompts: PromptSummary[];
  sessions: SessionSummary[];
  isLoadingPrompts: boolean;
  promptsError: string | null;
}

export interface CodingAgentComposerRefiner {
  isLoading: boolean;
  hasPreviousMessage: boolean;
  onRefine: () => void;
  onUndo: () => void;
}

export interface CodingAgentComposerAttachments {
  files: FilePart[];
  setFiles: React.Dispatch<React.SetStateAction<FilePart[]>>;
  onPasteFiles: (files: FileList) => void;
}

export interface CodingAgentComposerSubmit {
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  /** Locks submit and shows its spinner; clicking the spinner cancels when onCancel is set. */
  isLoading: boolean;
  disabled?: boolean;
  /** Content outside the draft (e.g. pending file comments) counts as sendable. */
  hasContent?: boolean;
  onCancel?: () => void;
}

export interface CodingAgentComposerProps {
  /** Needed by the internal PromptFormModal to resolve a selected prompt. */
  sessionId: string;
  draft: CodingAgentComposerDraft;
  capabilities: CodingAgentComposerCapabilities;
  refiner: CodingAgentComposerRefiner;
  submit: CodingAgentComposerSubmit;
  attachments?: CodingAgentComposerAttachments;
  /** Extra controls rendered in the left cluster before the skills control. */
  leadingControls?: React.ReactNode;
  /** Extra action rendered in the right cluster before submit (e.g. queue follow-up). */
  secondaryAction?: React.ReactNode;
  /** Content rendered inside the form above the textarea (banners, pending chip). */
  header?: React.ReactNode;
  placeholder?: string;
  formClassName?: string;
}

/**
 * Shared coding-agent prompt shell: leading skill chips, skills/prompts picker
 * with its support form modal, prompt refiner actions and submit control.
 * The draft stays owned by the parent, so session logic (parked draft, message
 * edit, mid-turn guards) remains outside this module.
 */
export const CodingAgentComposer: React.FC<CodingAgentComposerProps> = ({
  sessionId,
  draft,
  capabilities,
  refiner,
  submit,
  attachments,
  leadingControls,
  secondaryAction,
  header,
  placeholder = "Ask the coding agent...",
  formClassName,
}) => {
  const [promptModal, setPromptModal] = useState<PromptSummary | null>(null);
  // Governed by the composer so inserting a prompt closes the dropdown while
  // cancelling the form leaves it open for another pick.
  const [promptDropdownOpen, setPromptDropdownOpen] = useState(false);

  const {
    skills,
    isLoadingSkills,
    skillsError,
    prompts,
    sessions,
    isLoadingPrompts,
    promptsError,
  } = capabilities;

  const toggleSkill = (name: string) => {
    draft.setSelectedSkills((current) =>
      current.includes(name)
        ? current.filter((skill) => skill !== name)
        : [...current, name],
    );
  };

  const handlePromptSelect = (promptName: string) => {
    const prompt = prompts.find((item) => item.name === promptName);
    if (prompt) setPromptModal(prompt);
  };

  const handlePromptInsert = (text: string) => {
    draft.setInput(draft.input ? `${draft.input}\n\n${text}` : text);
    setPromptModal(null);
    setPromptDropdownOpen(false);
  };

  const hasDraftContent =
    !!draft.input.trim() ||
    draft.selectedSkills.length > 0 ||
    (attachments?.files.length ?? 0) > 0 ||
    !!submit.hasContent;
  const submitDisabled =
    !hasDraftContent || submit.isLoading || !!submit.disabled || !!draft.disabled;
  const refineDisabled = !draft.input.trim() || !!draft.disabled;

  const attachmentProps = attachments
    ? {
        files: attachments.files,
        setFiles: attachments.setFiles,
        onPasteFiles: attachments.onPasteFiles,
      }
    : {};

  return (
    <>
      <form onSubmit={submit.onSubmit} className={formClassName}>
        {header}
        <div className="relative w-full">
          <Textarea
            {...attachmentProps}
            onChangeInput={draft.setInput}
            input={draft.input}
            isLoading={submit.isLoading}
            isLoadingRefinedPrompt={refiner.isLoading}
            placeholder={placeholder}
            disabled={draft.disabled}
            leadingContent={
              draft.selectedSkills.length > 0 ? (
                <div
                  className="flex flex-wrap gap-2 px-4 pt-3"
                  aria-label="Selected skills"
                >
                  {draft.selectedSkills.map((skill) => (
                    <SkillChip
                      key={skill}
                      name={skill}
                      onRemove={
                        draft.skillsDisabled
                          ? undefined
                          : () => toggleSkill(skill)
                      }
                    />
                  ))}
                </div>
              ) : undefined
            }
          />
          <div className="absolute left-3 bottom-2 flex items-center space-x-2">
            {leadingControls}
            <SkillsControl
              skills={skills}
              selectedSkills={draft.selectedSkills}
              onToggle={toggleSkill}
              isLoading={isLoadingSkills}
              error={skillsError}
              prompts={prompts}
              isLoadingPrompts={isLoadingPrompts}
              promptsError={promptsError}
              onPromptSelect={handlePromptSelect}
              open={promptDropdownOpen}
              onOpenChange={setPromptDropdownOpen}
              disabled={draft.skillsDisabled}
            />
          </div>
          <div className="absolute right-3 bottom-2 flex items-center space-x-2">
            {refiner.hasPreviousMessage && (
              <ChatControl
                Icon={Undo}
                onClick={refiner.onUndo}
                aria-label="Undo refined prompt"
                disabled={draft.disabled}
              />
            )}
            <ChatControl
              Icon={WandSparkles}
              onClick={refiner.onRefine}
              disabled={refineDisabled}
              isLoading={refiner.isLoading}
              aria-label="Refine prompt"
            />
            {secondaryAction}
            <ChatControl
              Icon={ArrowUp}
              type="submit"
              aria-label="Send message"
              disabled={submitDisabled}
              isLoading={submit.isLoading}
              onLoadingClick={submit.onCancel}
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
    </>
  );
};
