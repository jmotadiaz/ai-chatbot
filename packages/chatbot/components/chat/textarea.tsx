import { useLayoutEffect, useRef } from "react";
import type { ClassValue } from "clsx";
import { Textarea as TextareaUI } from "@/components/ui/textarea";
import { cn } from "@/lib/utils/helpers";
import { PreviewFiles } from "@/components/chat/attachments/preview";
import type { FilePart } from "@/lib/features/attachment/types";

interface TextareaProps {
  input: string;
  onChangeInput: (input: string) => void;
  isLoading: boolean;
  isLoadingRefinedPrompt?: boolean;
  onPasteFiles?: (files: FileList) => void;
  ref?: React.Ref<HTMLTextAreaElement>;
  containerClassName?: ClassValue;
  textAreaClassName?: ClassValue;
  files?: FilePart[];
  setFiles?: React.Dispatch<React.SetStateAction<FilePart[]>>;
  placeholder?: string;
  /** Shown inside the card, above the attachments and the text. */
  leadingContent?: React.ReactNode;
  /**
   * Refuses input outright. Distinct from `isLoading`, which only blocks
   * submitting: a turn in flight still lets you compose the next message.
   * This is for a composer that cannot keep what you type — a skeleton whose
   * state is discarded the moment the real page mounts.
   */
  disabled?: boolean;
}

export const Textarea = ({
  input,
  onChangeInput,
  isLoadingRefinedPrompt,
  isLoading,
  onPasteFiles,
  containerClassName,
  textAreaClassName,
  files,
  setFiles,
  placeholder = "Say something...",
  leadingContent,
  disabled,
}: TextareaProps) => {
  const textAreaRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    if (!CSS.supports("field-sizing", "content") && textAreaRef.current) {
      textAreaRef.current.style.height = "auto";
      textAreaRef.current.style.height = `${textAreaRef.current.scrollHeight}px`;
    }
  }, [input]);

  const handleKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement> = (
    e
  ) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (input.trim() && !isLoading) {
        // @ts-expect-error err
        const form = e.target.closest("form");
        if (form) form.requestSubmit();
      }
    }
  };

  return (
    <div
      className={cn(
        "bg-card w-full rounded-2xl border border-border has-[:focus]:border-ring transition-colors overflow-hidden",
        containerClassName
      )}
    >
      {leadingContent}
      {files && setFiles && (
        <PreviewFiles
          files={files}
          setFiles={setFiles}
          className="m-3"
        />
      )}
      <div className="relative">
        <div
          className={cn(
            "absolute z-3 top-0 bottom-13 pt-4 px-4 left-0 w-full",
            isLoadingRefinedPrompt ? "block" : "hidden"
          )}
        >
          <div className="flex flex-col justify-around h-full w-full">
            <div className="w-full bg-secondary-accent rounded-2xl py-2 animate-pulse" />
            <div className="w-2/5 bg-secondary-accent rounded-2xl mt-2 py-2 animate-pulse" />
          </div>
        </div>
        <TextareaUI
          ref={textAreaRef}
          data-testid="chat-input"
          className={cn(
            "resize-none relative bg-transparent w-full min-h-14 max-h-80 overflow-auto rounded-2xl z-1 px-4 pt-3.5 pb-1 mb-13 placeholder:select-none",
            isLoadingRefinedPrompt ? "opacity-0 max-h-14" : "opacity-100",
            textAreaClassName
          )}
          theme="outline"
          disabled={disabled}
          value={input}
          onPaste={(e) => {
            onPasteFiles?.(e.clipboardData.files);
          }}
          placeholder={placeholder}
          onChange={(e) => {
            onChangeInput(e.target.value);
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
    </div>
  );
};
