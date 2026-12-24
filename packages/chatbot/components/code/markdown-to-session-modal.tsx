"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, Undo, WandSparkles, X } from "lucide-react";
import { toast } from "sonner";
import type { PromptSummary } from "coding-agent/client";
import { SkillChip } from "./skill-chip";
import { SkillsControl } from "./skills-control";
import { PromptFormModal } from "./prompt-form-modal";
import {
  ModelPickerSelector,
} from "@/components/chat/model-picker";
import { Textarea } from "@/components/chat/textarea";
import { ChatControl } from "@/components/chat/control";
import { createCodingAgentSession } from "@/lib/features/code/actions";
import { useSessionCapabilities } from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import { usePromptRefiner } from "@/lib/features/meta-prompt/hooks/use-prompt-refiner";
import { prependSkillCommands } from "@/lib/features/code/skill-commands";
import type { chatModelId } from "@/lib/features/foundation-model/config";

export interface MarkdownToSessionModalProps {
  onClose: () => void;
  /** File path whose Markdown content becomes the prompt body. */
  path: string;
  /** Full Markdown source, appended to the prefix. */
  content: string;
  project: string;
  sessionId: string;
}

interface WorkerModel {
  id: string;
  levels: unknown[];
}

export const MarkdownToSessionModal: React.FC<MarkdownToSessionModalProps> = ({
  onClose,
  path,
  content,
  project,
  sessionId,
}) => {
  const router = useRouter();
  const [prefix, setPrefix] = useState("");
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [isConverting, setIsConverting] = useState(false);
  const [promptModal, setPromptModal] = useState<PromptSummary | null>(null);
  const [promptDropdownOpen, setPromptDropdownOpen] = useState(false);
  // The session's metadata travels with the page: the file-browser page's
  // server render resolved it with the same bridge readers the chat uses, so
  // opening this modal never re-asks for skills or prompts.
  const capabilities = useSessionCapabilities();

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/agent/code/models");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as { models?: WorkerModel[] };
        if (!cancelled) setAvailableModels((data.models ?? []).map((m) => m.id));
      } catch {
        // The picker degrades to the session's model or stays empty.
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Default selection: the session we are browsing in, as received through
  // the capabilities context (its server render resolved it with the same
  // bridge readers the chat page uses); the user's pick wins over it.
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const fallbackModel = availableModels[0] ?? "";
  const modelId = selectedModel ?? capabilities.modelId ?? fallbackModel;
  const effectiveModelId = (modelId || "") as chatModelId;

  const {
    skills,
    isLoadingSkills,
    skillsError,
    prompts,
    sessions,
    isLoadingPrompts,
    promptsError,
  } = capabilities;

  const { isLoadingRefinedPrompt, refinePrompt, undo, hasPreviousMessage } =
    usePromptRefiner({
      input: prefix,
      setInput: setPrefix,
      mode: "coding-agent",
      contextHint: `The contents of the Markdown file ${path} will be appended as the prompt body after refinement.`,
      status: isConverting ? "submitted" : undefined,
    });

  const canSubmit =
    !isConverting &&
    !!effectiveModelId &&
    (!!prefix.trim() || selectedSkills.length > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const base = prependSkillCommands(prefix.trim(), selectedSkills);
    const prompt = base ? `${base}\n\n${content}` : content;
    setIsConverting(true);
    try {
      const session = await createCodingAgentSession(project, effectiveModelId, prompt);
      router.push(`/agent/code/${encodeURIComponent(project)}/${session.sessionId}`);
    } catch {
      toast.error("Failed to create coding agent session");
      setIsConverting(false);
    }
  };

  const toggleSkill = (name: string) =>
    setSelectedSkills((current) =>
      current.includes(name)
        ? current.filter((skill) => skill !== name)
        : [...current, name],
    );

  const handlePromptSelect = (promptName: string) => {
    const prompt = prompts.find((p) => p.name === promptName);
    if (prompt) setPromptModal(prompt);
  };

  const handlePromptInsert = (text: string) => {
    setPrefix((prev) => (prev ? `${prev}\n\n${text}` : text));
    setPromptModal(null);
    setPromptDropdownOpen(false);
  };

  const filename = path.split("/").pop() ?? path;

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        onClick={onClose}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`New session from ${filename}`}
          className="mx-4 flex max-h-[85vh] w-full max-w-2xl flex-col overflow-visible rounded-xl bg-popover shadow-2xl"
          onClick={(event) => event.stopPropagation()}
        >
        <div className="flex items-center justify-between border-b px-6 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">New session from {filename}</h2>
            <p className="truncate text-sm text-muted-foreground">
              The file&apos;s Markdown will be sent as the prompt body.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex items-center gap-3 px-6 pt-4">
          <span className="text-sm font-medium text-muted-foreground">Model</span>
          <div className="min-w-0 flex-1">
            <ModelPickerSelector
              id="markdown-to-session-model"
              selectedModel={modelId as chatModelId}
              setSelectedModel={setSelectedModel as (m: chatModelId) => void}
              models={availableModels as chatModelId[]}
              dropdownVariant="responsive-bottom-right"
            />
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-visible px-6 py-4">
          <div className="relative w-full">
            <Textarea
              onChangeInput={setPrefix}
              input={prefix}
              isLoading={isConverting}
              placeholder="Instructions for the session…"
              leadingContent={
                selectedSkills.length > 0 ? (
                  <div className="flex flex-wrap gap-2 px-4 pt-3" aria-label="Selected skills">
                    {selectedSkills.map((skill) => (
                      <SkillChip key={skill} name={skill} onRemove={() => toggleSkill(skill)} />
                    ))}
                  </div>
                ) : undefined
              }
            />
            <div className="absolute bottom-2 left-3 flex items-center space-x-2">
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
              />
            </div>
            <div className="absolute bottom-2 right-3 flex items-center space-x-2">
              {hasPreviousMessage && (
                <ChatControl Icon={Undo} onClick={undo} aria-label="Undo refined prompt" />
              )}
              <ChatControl
                Icon={WandSparkles}
                onClick={refinePrompt}
                disabled={!prefix.trim()}
                isLoading={isLoadingRefinedPrompt}
                aria-label="Refine prompt"
              />
              <ChatControl
                Icon={ArrowUp}
                type="submit"
                aria-label="Send message"
                disabled={!canSubmit}
                isLoading={isConverting}
              />
            </div>
          </div>
        </form>
        </div>
      </div>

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
