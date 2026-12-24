import type { UseChatHelpers } from "@ai-sdk/react";
import { useEffect, useRef, useState } from "react";
import { useGeneratedText } from "@/lib/utils/hooks/use-generated-text";
import type {
  RefinePromptMessage,
  RefinePromptMode,
} from "@/lib/features/meta-prompt/types";

export interface UsePromptRefinerParams {
  input: string;
  setInput: (value: string) => void;
  messages?: RefinePromptMessage[];
  mode?: RefinePromptMode;
  status?: UseChatHelpers<never>["status"];
  projectId?: string;
  projectTitle?: string;
  contextHint?: string;
}

export interface UsePromptRefinerReturn {
  isLoadingRefinedPrompt: boolean;
  refinePrompt: () => void;
  undo: () => void;
  hasPreviousMessage: boolean;
}

export const usePromptRefiner = ({
  input,
  setInput,
  messages = [],
  mode,
  status,
  projectId,
  projectTitle,
  contextHint,
}: UsePromptRefinerParams): UsePromptRefinerReturn => {
  const [previousMessage, setPreviousMessage] = useState<string | null>(null);
  const inputRef = useRef(input);
  const requestIdRef = useRef(0);
  const discardedBySubmitRef = useRef(false);
  const { generate, isLoading } = useGeneratedText({
    api: "/api/refine-prompt",
  });
  const isRefinePromptEnabled = !!input.trim().length && !isLoading;

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  useEffect(() => {
    if (status === "submitted") {
      discardedBySubmitRef.current = true;
      setPreviousMessage(null);
    }
  }, [status]);

  const refinePrompt = () => {
    if (!isRefinePromptEnabled) return;
    const submittedInput = input;
    const requestId = ++requestIdRef.current;
    discardedBySubmitRef.current = false;
    generate({
      prompt: submittedInput,
      body: {
        messages,
        mode,
        projectId,
        projectTitle,
        contextHint,
      },
      onFinish: (generatedText) => {
        if (requestId !== requestIdRef.current) return;
        if (discardedBySubmitRef.current) return;
        if (inputRef.current !== submittedInput) return;
        if (typeof generatedText !== "string") return;
        setPreviousMessage(submittedInput);
        setInput(generatedText);
      },
    });
  };

  const undo = () => {
    if (previousMessage) {
      setInput(previousMessage);
      setPreviousMessage(null);
    }
  };

  return {
    isLoadingRefinedPrompt: isLoading,
    refinePrompt,
    undo,
    hasPreviousMessage: !!previousMessage,
  };
};
