"use client";

import { ArrowUp, WandSparkles, Undo } from "lucide-react";
import { Textarea } from "@/components/chat/textarea";
import { ChatControl } from "@/components/chat/control";
import { ModelPicker } from "@/components/chat/model-picker";
import { ChatComposerMenu } from "@/components/chat/composer-menu";
import { cn } from "@/lib/utils/helpers";
import { useChatContext } from "@/components/chat/provider";
import { usePromptRefiner } from "@/lib/features/meta-prompt/hooks/use-prompt-refiner";

import { handleFileUpload } from "@/lib/features/attachment/utils";
import { getChatConfigurationByModelId } from "@/lib/features/foundation-model/config";
import { useModelCatalog } from "@/lib/features/foundation-model/model-catalog-context";
import { ChatConversation } from "@/components/chat/conversation";

export interface ChatProps {
  className?: string;
}

const Chat: React.FC<ChatProps> = ({ className }) => {
  const {
    messages,
    input,
    setInput,
    files,
    handleSubmit,
    title,
    status,
    sendEnabled,
    stop,
    selectedModel,
    setFiles,
    handleFileChange,
    refinePromptMode,
    projectId,
    chatMode,
    setChatMode,
    temperature,
    topP,
    topK,
    webSearchNumResults,
    ragMaxResources,
    minRagResourcesScore,
    setConfig,
  } = useChatContext();
  const { isLoadingRefinedPrompt, refinePrompt, undo, hasPreviousMessage } =
    usePromptRefiner({
      input,
      setInput,
      messages,
      mode: refinePromptMode,
      status,
      projectId,
    });
  const modelConfig = getChatConfigurationByModelId(useModelCatalog(), selectedModel);

  const onPasteFiles = (files: FileList) => {
    handleFileUpload(setFiles, files, modelConfig.supportedFiles);
  };

  const isLoading = status === "streaming" || status === "submitted";
  return (
    <div
      data-testid="chat-container"
      className={cn(
        "flex flex-col relative",
        messages.length ? "h-full" : "h-vh gap-10",
        className,
      )}
    >
      <ChatConversation
        messages={messages}
        status={status}
        title={title}
        className={cn("pt-4", messages.length && "flex-1")}
        reload={true}
      />
      <form
        onSubmit={handleSubmit}
        className="bg-(--background) w-full max-w-5xl mx-auto pb-4 px-4 relative"
      >
        <div className="relative w-full">
          <Textarea
            onChangeInput={setInput}
            input={input}
            isLoading={isLoading}
            onPasteFiles={onPasteFiles}
            isLoadingRefinedPrompt={isLoadingRefinedPrompt}
            files={files}
            setFiles={setFiles}
          />
          <div className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-0.5">
              <ChatComposerMenu
                attachments={{
                  handleFileChange,
                  supportedFiles: modelConfig.supportedFiles,
                }}
                chatMode={
                  projectId
                    ? undefined
                    : { value: chatMode, onValueChange: setChatMode }
                }
                settings={{
                  temperature,
                  topP,
                  topK,
                  webSearchNumResults,
                  ragMaxResources,
                  minRagResourcesScore,
                  chatMode,
                  setConfig,
                }}
              />
              <span
                aria-hidden="true"
                className="mx-1 hidden h-4.5 w-px shrink-0 bg-border sm:block"
              />
              <ModelPicker id="chat-model-picker" />
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {hasPreviousMessage && (
                <ChatControl
                  Icon={Undo}
                  onClick={undo}
                  aria-label="Undo refined prompt"
                />
              )}
              {refinePromptMode && (
                <ChatControl
                  Icon={WandSparkles}
                  onClick={refinePrompt}
                  disabled={!input.trim()}
                  isLoading={isLoadingRefinedPrompt}
                  aria-label="Refine prompt"
                />
              )}
              <ChatControl
                Icon={ArrowUp}
                type="submit"
                aria-label="Send message"
                disabled={!sendEnabled || isLoadingRefinedPrompt}
                isLoading={isLoading}
                onLoadingClick={stop}
              />
            </div>
          </div>
        </div>
      </form>
    </div>
  );
};

export default Chat;
