import { generateText, isStepCount } from "ai";
import {
  codingAgentMetaPrompt,
  continuationMetaPrompt,
  initialMetaPrompt,
  systemMetaPrompt,
} from "./prompts";
import type { RefinePromptInput, RefinePromptMessage } from "./types";
import { RAG_TOOL } from "@/lib/features/rag/constants";
import { ragFactory } from "@/lib/features/rag/tool";
import { warmModelCatalog } from "@/lib/infrastructure/ai/catalog";
import { inferenceKit } from "@/lib/infrastructure/ai/inference-kit";

const escapeClosingTag = (value: string, tag: string): string =>
  value.replace(new RegExp(`</${tag}>`, "gi"), `&lt;/${tag}>`);

const wrapTag = (tag: string, content: string): string =>
  `<${tag}>\n${escapeClosingTag(content, tag)}\n</${tag}>`;

const messageText = (message: RefinePromptMessage): string =>
  (message.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");

const formatChatHistory = (messages: RefinePromptMessage[]): string =>
  messages
    .map((message) => {
      const text = messageText(message).trim();
      if (!text) return null;
      const role =
        message.role === "user"
          ? "User"
          : message.role === "assistant"
            ? "Assistant"
            : message.role;
      return `${role}: ${text}`;
    })
    .filter((line): line is string => line !== null)
    .join("\n");

const buildFramedPrompt = ({
  input,
  history,
}: {
  input: string;
  history?: string;
}): string => {
  const sections: string[] = [];
  if (history && history.trim().length > 0) {
    sections.push(wrapTag("chat_history", history));
  }
  sections.push(wrapTag("original_prompt", input));
  return sections.join("\n\n");
};

export async function refinePrompt({
  input,
  messages,
  projectId,
  userId,
  mode = "chat",
}: RefinePromptInput) {
  await warmModelCatalog();
  if (mode === "system-prompt") {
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
    prompt: buildFramedPrompt({ input }),
  });

  return text;
}

async function refineChatPrompt({
  input,
  messages = [],
}: Pick<RefinePromptInput, "input" | "messages">) {
  const history = formatChatHistory(messages ?? []);
  const metaPrompt =
    history.length > 0 ? continuationMetaPrompt : initialMetaPrompt;

  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: metaPrompt,
    prompt: buildFramedPrompt({ input, history }),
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
    prompt: buildFramedPrompt({ input }),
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
