"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import type { PromptSummary } from "coding-agent/client";
import { segmentedListClass, segmentedTabClass } from "@/components/ui/segmented";
import { cn } from "@/lib/utils/helpers";
import type { CodingAgentSkill } from "@/lib/features/code/skills/types";

export type { CodingAgentSkill } from "@/lib/features/code/skills/types";

export interface SkillsPanelProps {
  skills: CodingAgentSkill[];
  selectedSkills: string[];
  onToggle: (name: string) => void;
  isLoading?: boolean;
  error?: string | null;
  prompts?: PromptSummary[];
  isLoadingPrompts?: boolean;
  promptsError?: string | null;
  onPromptSelect?: (promptName: string) => void;
}

const TABS = [
  { id: "skills", label: "Skills" },
  { id: "prompts", label: "Prompts" },
] as const;

type TabId = (typeof TABS)[number]["id"];

/** Searchable lists of the project's skills and prompts, one tab each. */
export const SkillsPanel: React.FC<SkillsPanelProps> = ({
  skills,
  selectedSkills,
  onToggle,
  isLoading = false,
  error,
  prompts = [],
  isLoadingPrompts = false,
  promptsError,
  onPromptSelect,
}) => {
  const [activeTab, setActiveTab] = useState<TabId>("skills");
  // Single shared input: lives in the panel (lifted state) so switching
  // tabs does not unmount the <input> and the virtual keyboard does not
  // close and reopen. The query is preserved across tab changes.
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const filteredSkills = skills.filter((s) => matchesName(s.name, query));
  const filteredPrompts = prompts.filter((p) => matchesName(p.name, query));

  const handleEnter = () => {
    if (activeTab === "skills") {
      if (isLoading || error) return;
      const first = filteredSkills[0];
      if (first) onToggle(first.name);
    } else {
      if (isLoadingPrompts || promptsError) return;
      const first = filteredPrompts[0];
      if (first) onPromptSelect?.(first.name);
    }
  };

  return (
    <div className="px-1 pb-1">
      <div className={cn(segmentedListClass, "flex")} role="tablist">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            // A tap would move focus to the button and close the keyboard:
            // focus theft is prevented and focus is returned to the input in
            // the same gesture so the keyboard does not flicker. Via keyboard
            // (Tab+Enter) focus keeps working as usual.
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              setActiveTab(id);
              inputRef.current?.focus();
            }}
            className={cn(segmentedTabClass(activeTab === id), "flex-1")}
          >
            {label}
          </button>
        ))}
      </div>
      {/*
       * Single input below the tabs, outside the scroll: mounted once per
       * opening so focus (and the keyboard) is not lost when switching
       * tabs. Only its label/placeholder changes with the active tab.
       */}
      <PopupFilterInput
        value={query}
        onChange={setQuery}
        onEnter={handleEnter}
        inputRef={inputRef}
        activeTab={activeTab}
      />
      {/* Keyed so an open description does not carry over between tabs. */}
      {activeTab === "skills" ? (
        <OptionList
          key="skills"
          options={filteredSkills}
          isLoading={isLoading}
          loadingMessage="Loading skills…"
          error={error}
          emptyMessage={
            skills.length === 0
              ? "No skills are available for this project."
              : `No results for "${query.trim()}".`
          }
          selected={selectedSkills}
          onSelect={onToggle}
        />
      ) : (
        <OptionList
          key="prompts"
          options={filteredPrompts}
          isLoading={isLoadingPrompts}
          loadingMessage="Loading prompts…"
          error={promptsError}
          emptyMessage={
            prompts.length === 0
              ? "No prompts available."
              : `No results for "${query.trim()}".`
          }
          onSelect={(name) => onPromptSelect?.(name)}
        />
      )}
    </div>
  );
};

/** v1 match: `name` only, case-insensitive, substring on `trim()`. */
function matchesName(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return name.toLowerCase().includes(q);
}

interface PopupFilterInputProps {
  value: string;
  onChange: (next: string) => void;
  onEnter: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  activeTab: "skills" | "prompts";
}

const PopupFilterInput: React.FC<PopupFilterInputProps> = ({
  value,
  onChange,
  onEnter,
  inputRef,
  activeTab,
}) => {
  // Post-animation autofocus only on mount (popup opening): the input does
  // not unmount when switching tabs, so focus/keyboard are preserved.
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 200);
    return () => clearTimeout(t);
  }, [inputRef]);

  const ariaLabel = activeTab === "skills" ? "Filter skills" : "Filter prompts";
  const placeholder =
    activeTab === "skills" ? "Filter skills…" : "Filter prompts…";

  return (
    // Div (not form): the control lives inside the composer's <form> and a
    // nested <form> would trigger message submits on Enter.
    <div role="search" className="py-1.5">
      <div className="relative">
        <Search
          size={14}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
        />
        <input
          ref={inputRef}
          type="search"
          role="searchbox"
          aria-label={ariaLabel}
          data-testid="skills-prompts-filter-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onEnter();
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          className="h-9 w-full rounded-lg border border-border bg-transparent pr-8 pl-9 text-sm outline-none placeholder:text-muted-foreground focus:border-ring"
        />
        {value && (
          <button
            type="button"
            aria-label="Clear filter"
            onClick={() => {
              onChange("");
              inputRef.current?.focus();
            }}
            className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:bg-secondary-accent hover:text-foreground"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
};

interface OptionListProps {
  options: { name: string; description: string }[];
  isLoading: boolean;
  loadingMessage: string;
  error?: string | null;
  emptyMessage: string;
  onSelect: (name: string) => void;
  /** Makes the options toggles; without it, picking one is a one-off action. */
  selected?: string[];
}

/**
 * Names only, so the list stays scannable: descriptions run to several lines.
 * Each row has its own chevron that reveals its description in place, one at a
 * time and without selecting it, which works the same by click, tap or keyboard.
 */
const OptionList: React.FC<OptionListProps> = ({
  options,
  isLoading,
  loadingMessage,
  error,
  emptyMessage,
  onSelect,
  selected,
}) => {
  const [described, setDescribed] = useState<string | null>(null);
  const describedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (described) describedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [described]);

  const message = isLoading ? loadingMessage : (error ?? null);

  return (
    <div className="h-[min(18rem,40svh)] overflow-y-auto scrollbar-custom">
      {message || options.length === 0 ? (
        <p
          role={error && !isLoading ? "alert" : undefined}
          className={cn(
            "px-3 py-6 text-center text-sm",
            error && !isLoading
              ? "text-red-600 dark:text-red-400"
              : "text-muted-foreground",
          )}
        >
          {message ?? emptyMessage}
        </p>
      ) : (
        options.map(({ name, description }) => {
          const isSelected = selected?.includes(name) ?? false;
          const isDescribed = described === name;
          return (
            <div key={name} ref={isDescribed ? describedRef : undefined}>
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => onSelect(name)}
                  aria-pressed={selected ? isSelected : undefined}
                  className="flex h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm transition-colors hover:bg-secondary-accent lg:h-9"
                >
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {isSelected && <Check size={16} aria-hidden="true" />}
                </button>
                {description && (
                  <button
                    type="button"
                    aria-label={`Description of ${name}`}
                    aria-expanded={isDescribed}
                    title={isDescribed ? "Hide description" : "Show description"}
                    onClick={() => setDescribed(isDescribed ? null : name)}
                    className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-secondary-accent hover:text-foreground aria-expanded:text-foreground lg:size-9"
                  >
                    <ChevronDown
                      size={14}
                      className={cn(
                        "transition-transform",
                        isDescribed && "rotate-180",
                      )}
                    />
                  </button>
                )}
              </div>
              {isDescribed && (
                <p className="animate-fade px-3 pt-0.5 pb-3 text-[13px] leading-normal wrap-anywhere text-muted-foreground">
                  {description}
                </p>
              )}
            </div>
          );
        })
      )}
    </div>
  );
};
