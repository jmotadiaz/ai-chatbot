"use client";

import { FileText, ImageIcon, Plus, Shield, Brain } from "lucide-react";
import { useChatContext } from "@/components/chat/provider";
import { Button } from "@/components/ui/button";
import { Select, useSelect } from "@/components/ui/select";
import type { chatModelId } from "@/lib/features/foundation-model/config";
import { cn } from "@/lib/utils/helpers";
import { findChatConfigurationByModelId } from "@/lib/features/foundation-model/config";
import { useModelCatalog } from "@/lib/features/foundation-model/model-catalog-context";
import {
  MetaIcon,
  ClaudeIcon,
  OpenaiIcon,
  LogoIcon,
  QwenIcon,
  DeepseekIcon,
  MoonshotIcon,
  GrokIcon,
  PerplexityIcon,
  GeminiIcon,
  TextIcon,
  MistralIcon,
  MiniMaxIcon,
  ZaiIcon,
  XiaomiIcon,
  NvidiaIcon,
  TencentIcon,
  StepfunIcon,
  SubquadraticIcon,
} from "@/components/ui/icons";

interface ModelPickerProps {
  id: string;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({ id }) => {
  const { selectedModel, setSelectedModel } = useModelPicker();
  const { availableModels } = useChatContext();

  return (
    <ModelPickerSelector
      id={id}
      {...{ selectedModel, setSelectedModel, models: availableModels }}
      triggerVariant="compact"
      dropdownVariant="responsive-top-right"
    />
  );
};

export interface ModelPickerLoadingProps {
  animated?: boolean;
}

export const ModelPickerLoading: React.FC<ModelPickerLoadingProps> = ({
  animated = true,
}) => {
  return (
    <div
      className={cn("mx-2 h-4 w-32 rounded-md bg-secondary-accent", {
        "animate-pulse": animated,
      })}
    />
  );
};

export interface ModelPickerSelectorProps {
  selectedModel: chatModelId;
  setSelectedModel: (model: chatModelId) => void;
  models: chatModelId[];
  id: string;
  dropdownVariant?: React.ComponentProps<typeof Select.Dropdown>["variant"];
  /** `compact` reads as one more composer control instead of a heading. */
  triggerVariant?: "select" | "compact" | "button";
  /**
   * Mid-turn lock (ticket 03, coding agent only): the model is snapshotted
   * when the run starts and the change would not apply until the next Turn.
   */
  disabled?: boolean;
}

export const ModelPickerSelector: React.FC<ModelPickerSelectorProps> = ({
  selectedModel,
  setSelectedModel,
  models,
  id,
  dropdownVariant,
  triggerVariant = "select",
  disabled = false,
}) => {
  const { getSelectTriggerProps, getSelectContentProps, getSelectItemProps } =
    useSelect({
      value: selectedModel,
      onValueChange: setSelectedModel,
      id,
    });

  const { isOpen, toggle } = getSelectTriggerProps();

  return (
    <Select.Container>
      {triggerVariant === "button" ? (
        <div className="flex flex-col items-center justify-center gap-2 group select-none">
          <Button
            variant="outline"
            size="icon"
            role="combobox"
            aria-controls={`dropdown-${id}`}
            aria-expanded={isOpen}
            onClick={toggle}
            className="rounded-full"
          >
            <Plus size={24} strokeWidth={2} />
          </Button>
          <span
            onClick={toggle}
            className="font-medium text-muted-foreground group-hover:text-foreground transition-colors cursor-pointer"
          >
            Add Model
          </span>
        </div>
      ) : (
        <Select.Trigger
          className={cn(
            "text-[15px] disabled:cursor-not-allowed disabled:opacity-40",
            triggerVariant === "compact" &&
              "text-sm font-normal text-muted-foreground enabled:hover:text-foreground aria-expanded:bg-secondary-accent aria-expanded:text-foreground",
          )}
          disabled={disabled}
          {...getSelectTriggerProps()}
        />
      )}
      <Select.Dropdown
        {...getSelectContentProps()}
        {...(dropdownVariant && { variant: dropdownVariant })}
        className="max-h-[400px] lg:max-h-[min(600px,50svh)] min-w-64 overflow-auto scrollbar-none"
      >
        {models.map((modelId) => (
          <Select.Item
            className="px-0 py-0"
            {...getSelectItemProps(modelId)}
            key={modelId}
          >
            <ModelItem name={modelId} />
          </Select.Item>
        ))}
      </Select.Dropdown>
    </Select.Container>
  );
};

/** Company is a free-form string from the catalog: unknown ones fall back to the logo. */
const icons: Record<string, React.ComponentType<{ size: number }>> = {
  openai: OpenaiIcon,
  anthropic: ClaudeIcon,
  meta: MetaIcon,
  google: GeminiIcon,
  xai: GrokIcon,
  deepseek: DeepseekIcon,
  perplexity: PerplexityIcon,
  alibaba: QwenIcon,
  moonshotai: MoonshotIcon,
  mistral: MistralIcon,
  minimax: MiniMaxIcon,
  nvidia: NvidiaIcon,
  zai: ZaiIcon,
  xiaomi: XiaomiIcon,
  stepfun: StepfunIcon,
  subquadratic: SubquadraticIcon,
  tencent: TencentIcon,
  "ai chatbot": LogoIcon,
  "ai-chatbot": LogoIcon,
};

interface ModelItemProps {
  name: chatModelId;
}

export const ModelItem: React.FC<ModelItemProps> = ({ name }) => {
  const catalog = useModelCatalog();
  const config = findChatConfigurationByModelId(catalog, name);
  if (!config) {
    return (
      <div className="flex items-center space-x-6 py-4 px-8 lg:pl-4">
        <LogoIcon size={20} />
        <div className="flex flex-col space-y-1">
          <div className="font-medium text-[15px]">{name}</div>
        </div>
      </div>
    );
  }
  const CompanyIcon = icons[config.company] || LogoIcon;
  return (
    <div className="flex items-center space-x-6 py-4 px-8 lg:pl-4">
      <CompanyIcon size={20} />
      <div className="flex flex-col space-y-1">
        <div className="font-medium text-[15px]">{name}</div>
        <div className="flex flex-col text-xs text-gray-500 dark:text-gray-400">
          <div className="flex items-center">
            <div className="font-mono font-medium text-lg relative top-[1px]">
              I:
            </div>
            <div>
              <TextIcon size={16} />
            </div>
            {config.supportedFiles.map((supportedFile) => {
              switch (supportedFile) {
                case "img":
                  return (
                    <div
                      key={`${name}-supported-input-${supportedFile}`}
                      className="ml-1"
                    >
                      <ImageIcon key={supportedFile} size={16} />
                    </div>
                  );
                case "pdf":
                  return (
                    <div
                      key={`${name}-supported-input-${supportedFile}`}
                      className="ml-1"
                    >
                      <FileText key={supportedFile} size={16} />
                    </div>
                  );
              }
            })}
            <div className="font-mono font-medium mx-2">|</div>
            <div className="font-mono font-medium text-lg relative top-[1px]">
              O:
            </div>
            <div>
              <TextIcon size={16} />
            </div>
            {config.supportedOutput.map((supportedFile) => {
              switch (supportedFile) {
                case "img":
                  return (
                    <div
                      key={`${name}-supported-output-${supportedFile}`}
                      className="ml-1"
                    >
                      <ImageIcon key={supportedFile} size={16} />
                    </div>
                  );
              }
            })}
            {config.reasoning && (
              <>
                <div className="font-mono font-medium mx-2">|</div>
                <div>
                  <Brain size={16} />
                </div>
              </>
            )}
            {config.zeroDataRetention && (
              <>
                <div className="font-mono font-medium mx-2">|</div>
                <div>
                  <Shield size={16} />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const useModelPicker = (): Omit<
  ModelPickerSelectorProps,
  "models" | "id"
> => {
  const { selectedModel, setConfig } = useChatContext();
  const catalog = useModelCatalog();

  const setSelectedModel = (model: chatModelId) => {
    const config = findChatConfigurationByModelId(catalog, model);
    setConfig({
      selectedModel: model,
      ...(config ?? {}),
    });
  };

  return {
    selectedModel,
    setSelectedModel,
  };
};
