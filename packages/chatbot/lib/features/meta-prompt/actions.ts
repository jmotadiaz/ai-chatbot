import { convertToModelMessages, generateText, isStepCount } from "ai";
import {
  codingAgentMetaPrompt,
  continuationMetaPrompt,
  initialMetaPrompt,
  systemMetaPrompt,
} from "./prompts";
import { RefinePromptInput } from "./types";
import { RAG_TOOL } from "@/lib/features/rag/constants";
import { ragFactory } from "@/lib/features/rag/tool";
import { warmModelCatalog } from "@/lib/infrastructure/ai/catalog";
import { inferenceKit } from "@/lib/infrastructure/ai/inference-kit";

export async function refinePrompt({
  input,
  messages,
  projectId,
  userId,
  mode = "chat",
}: RefinePromptInput) {
  await warmModelCatalog();
  if (mode === "project") {
    return refineSystemPrompt({ input, projectId, userId });
  }

  if (mode === "coding-agent") {
    return refineCodingAgentPrompt({ input });
  }

  return refineChatPrompt({ input, messages });
}

async function refineCodingAgentPrompt({
  input,
}: Pick<RefinePromptInput, "input">) {
  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: codingAgentMetaPrompt,
    prompt: input,
  });

  return text;
}

async function refineChatPrompt({
  input,
  messages = [],
}: Pick<RefinePromptInput, "input" | "messages">) {
  const modelMessages = await convertToModelMessages([
    ...(messages ?? []).map((message) => ({
      ...message,
      parts: message.parts.filter((part) => part.type === "text"),
    })),
    {
      role: "user",
      parts: [
        {
          type: "text",
          text: input,
        },
      ],
    },
  ]);

  const metaPrompt =
    messages.length > 0 ? continuationMetaPrompt : initialMetaPrompt;

  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: metaPrompt,
    messages: modelMessages,
  });

  return text;
}

async function refineSystemPrompt({
  input,
  projectId,
  userId,
}: Pick<RefinePromptInput, "input" | "projectId" | "userId">) {
  let ragCalled = false;

  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: systemMetaPrompt,
    prompt: input,
    stopWhen: isStepCount(3),
    tools: ragFactory({
      projectId,
      userId,
    }),
    activeTools: [],
    prepareStep: async () => {
      if (!ragCalled && projectId) {
        ragCalled = true;
        return {
          activeTools: [RAG_TOOL],
          toolChoice: { type: "tool", toolName: RAG_TOOL },
        };
      }
    },
  });

  return text;
}
