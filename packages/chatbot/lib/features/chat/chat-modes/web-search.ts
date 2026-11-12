import { isStepCount } from "ai";
import { ChatbotMessage } from "@/lib/features/chat/types";
import { WEB_SEARCH_TOOL } from "@/lib/features/web-search/constants";
import type { ChatModelSelection } from "@/lib/features/chat/chat-modes/model";
import {
  createChatAgent,
  resolveChatModel,
} from "@/lib/features/chat/chat-modes/model";
import {
  urlContextFactory,
  webSearchFactory,
} from "@/lib/features/web-search/tools";
import {
  hasToExecuteUrlContext,
  urlContextStep,
} from "@/lib/features/chat/chat-modes/url-context-step";
import { WEB_SEARCH_AGENT_PROMPT } from "@/lib/features/chat/chat-modes/prompts";
import { withMessageProcessing } from "@/lib/features/chat/chat-modes/utils";

interface CreateWebSearchAgentParams {
  selection: ChatModelSelection;
  messages: ChatbotMessage[];
  webSearchNumResults: number;
  memoryContext?: string | null;
}

export const createWebSearchAgent = ({
  selection,
  messages,
  webSearchNumResults,
  memoryContext,
}: CreateWebSearchAgentParams) => {
  const toolSet = {
    ...webSearchFactory({
      webSearchNumResults,
    }),
    ...urlContextFactory(),
  };

  const instructions = memoryContext
    ? `${WEB_SEARCH_AGENT_PROMPT}\n\n${memoryContext}`
    : WEB_SEARCH_AGENT_PROMPT;

  const modelConfiguration = resolveChatModel(selection);

  return createChatAgent(selection, {
    instructions,
    tools: toolSet,
    overrides: {
      maxRetries: 3,
      stopWhen: isStepCount(5),
      activeTools: [WEB_SEARCH_TOOL],
      prepareStep: withMessageProcessing(
        modelConfiguration,
        async ({ stepNumber }) => {
          if (stepNumber === 0 && (await hasToExecuteUrlContext(messages))) {
            return urlContextStep();
          }
          // AI SDK 7 carries a `prepareStep` instructions override into the
          // following steps. Return the agent's own instructions so the URL
          // context prompt stays a one-step override, as it was in v6.
          return { instructions };
        },
      ),
    },
  });
};
