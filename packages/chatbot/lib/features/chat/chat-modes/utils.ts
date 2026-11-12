import {
  StepResult,
  ToolSet,
  pruneMessages,
  type PrepareStepFunction,
} from "ai";
import type { ModelConfiguration } from "@/lib/infrastructure/ai/types";
import { Tool } from "@/lib/features/chat/types";

export const hasToolCallSteps = <T extends ToolSet>({
  steps,
  toolName,
}: {
  steps: StepResult<T>[];
  toolName: Tool;
}) => {
  return steps.some((step) =>
    step.toolCalls.some((toolCall) => toolCall.toolName === toolName),
  );
};

/**
 * Wraps a prepareStep function to:
 * 1. Prune reasoning from messages when the model doesn't support it
 *
 * The inner prepareStep's result always takes priority via spread order.
 */
export const withMessageProcessing = <T extends ToolSet>(
  modelConfiguration: ModelConfiguration,
  innerPrepareStep?: PrepareStepFunction<T>,
): PrepareStepFunction<T> => {
  return async (context) => {
    const innerResult = await innerPrepareStep?.(context);

    const processedMessages = modelConfiguration.supportsReasoning
      ? context.messages
      : pruneMessages({ messages: context.messages, reasoning: "all" });

    return {
      messages: processedMessages,
      ...innerResult,
    };
  };
};
