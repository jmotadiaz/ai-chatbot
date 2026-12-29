"use client";

import { startTransition, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Plus,
  Puzzle,
  Settings2,
  X,
} from "lucide-react";
import { SkillsPanel, type SkillsPanelProps } from "./skills-panel";
import type {
  ChatModelConfiguration,
  ThinkingLevel,
} from "@/lib/features/foundation-model/config";
import { AttachmentOptions } from "@/components/chat/attachments/control";
import { ChatControl } from "@/components/chat/control";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/dropdown";
import { cn } from "@/lib/utils/helpers";

export interface ComposerMenuAttachments {
  supportedFiles: ChatModelConfiguration["supportedFiles"];
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export interface ComposerMenuReasoning {
  /** Level that will be applied on the next Turn; `null` while unknown. */
  level: ThinkingLevel | null;
  /** Levels of the model selected in the picker. */
  levels: ThinkingLevel[];
  onSelect: (level: ThinkingLevel) => void;
}

export interface ComposerMenuProps {
  skills: SkillsPanelProps;
  attachments?: ComposerMenuAttachments;
  reasoning?: ComposerMenuReasoning;
  /**
   * The parent governs opening: the prompts flow closes the menu when it
   * inserts the text, but leaves it open on cancel.
   */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Mid-turn lock (ticket 03): nothing in here travels in the plain-text
   * queue or would apply before the next Turn.
   */
  disabled?: boolean;
}

type View = "root" | "skills" | "reasoning";

const ROW_CLASS =
  "flex h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-0 text-left text-sm text-foreground transition-colors first:pt-0 last:pb-0 hover:bg-secondary-accent lg:h-9";

/**
 * Everything that shapes the next message besides its text and its model:
 * attachments, skills, prompts and the reasoning effort.
 */
export const ComposerMenu: React.FC<ComposerMenuProps> = ({
  skills,
  attachments,
  reasoning,
  open,
  onOpenChange,
  disabled = false,
}) => {
  // The model does not reason (only "off" available): no such row.
  const hasReasoning = (reasoning?.levels.length ?? 0) > 1;
  // With nothing else to offer there is no first level to go through.
  const home: View = attachments || hasReasoning ? "root" : "skills";
  const [view, setView] = useState<View>(home);

  const setOpen = (next: boolean) => {
    startTransition(() => {
      if (next) setView(home);
      onOpenChange(next);
    });
  };
  const close = () => setOpen(false);

  const heading = (title: string) => (
    <div className="flex h-11 items-center gap-1 lg:h-10">
      {home === "root" ? (
        <Button
          variant="icon"
          size="icon"
          type="button"
          aria-label="Back"
          title="Back"
          className="size-10 lg:size-8"
          onClick={() => setView("root")}
        >
          <ArrowLeft className="size-4" />
        </Button>
      ) : (
        <span className="w-2" />
      )}
      <span className="flex-1 truncate text-sm font-medium">{title}</span>
      <Button
        variant="icon"
        size="icon"
        type="button"
        aria-label="Close menu"
        title="Close"
        className="size-10 lg:size-8"
        onClick={close}
      >
        <X className="size-4" />
      </Button>
    </div>
  );

  return (
    <Dropdown.Container data-testid="coding-agent-composer-menu">
      <ChatControl
        Icon={Plus}
        aria-label="Message options"
        title="Attach files, skills and reasoning"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      />
      <Dropdown.Popup
        isShown={open}
        close={close}
        variant="responsive-top-right"
        className={cn(view === "skills" ? "lg:w-88" : "lg:w-68")}
        avoidKeyboard
        role="dialog"
        aria-label="Message options"
      >
        {view === "root" && (
          <div className="p-1">
            {attachments && (
              <div
                role="group"
                aria-label="Attachment options"
                className="mb-1 border-b border-border pb-1"
              >
                <AttachmentOptions
                  supportedFiles={attachments.supportedFiles}
                  onFileChange={(e) => {
                    close();
                    attachments.onFileChange(e);
                  }}
                  itemClassName={cn(
                    ROW_CLASS,
                    "font-normal [&_svg]:size-[18px] [&_svg]:text-muted-foreground",
                  )}
                />
              </div>
            )}
            <button
              type="button"
              className={ROW_CLASS}
              onClick={() => setView("skills")}
            >
              <Puzzle size={18} className="text-muted-foreground" />
              <span className="flex-1">Skills and prompts</span>
              {skills.selectedSkills.length > 0 && (
                <span className="text-muted-foreground">
                  {skills.selectedSkills.length}
                </span>
              )}
              <ChevronRight size={14} className="text-muted-foreground" />
            </button>
            {reasoning && hasReasoning && (
              <button
                type="button"
                className={cn(ROW_CLASS, "disabled:opacity-40")}
                disabled={reasoning.level === null}
                onClick={() => setView("reasoning")}
              >
                <Settings2 size={18} className="text-muted-foreground" />
                <span className="flex-1">Reasoning effort</span>
                <span className="text-muted-foreground capitalize">
                  {reasoning.level ?? "…"}
                </span>
                <ChevronRight size={14} className="text-muted-foreground" />
              </button>
            )}
          </div>
        )}
        {view === "skills" && (
          <div className="p-1">
            {heading("Skills and prompts")}
            <SkillsPanel {...skills} />
          </div>
        )}
        {view === "reasoning" && reasoning && (
          <div className="p-1">
            {heading("Reasoning effort")}
            <div role="menu" aria-label="Reasoning effort">
              {reasoning.levels.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="menuitemradio"
                  aria-checked={level === reasoning.level}
                  className={cn(ROW_CLASS, "justify-between capitalize")}
                  onClick={() => {
                    reasoning.onSelect(level);
                    close();
                  }}
                >
                  {level}
                  {level === reasoning.level && <Check size={16} />}
                </button>
              ))}
            </div>
          </div>
        )}
      </Dropdown.Popup>
    </Dropdown.Container>
  );
};
