import { generateText, isStepCount } from "ai";
import {
  codingAgentContinuationMetaPrompt,
  codingAgentMetaPrompt,
  continuationMetaPrompt,
  initialMetaPrompt,
  systemMetaPrompt,
} from "./prompts";
import type { RefinePromptInput, RefinePromptMessage } from "./types";
import { RAG_TOOL } from "@/lib/features/rag/constants";
import { projectHasResources } from "@/lib/features/rag/queries";
import { ragFactory } from "@/lib/features/rag/tool";
import { warmModelCatalog } from "@/lib/infrastructure/ai/catalog";
import { inferenceKit } from "@/lib/infrastructure/ai/inference-kit";

const MAX_CODING_AGENT_HISTORY_MESSAGES = 10;

const escapeClosingTag = (value: string, tag: string): string =>
  value.replace(new RegExp(`</${tag}>`, "gi"), `&lt;/${tag}>`);

const wrapTag = (tag: string, content: string): string =>
  `<${tag}>\n${escapeClosingTag(content, tag)}\n</${tag}>`;

const attachmentMarker = (
  filename: string | undefined,
  mediaType: string | undefined,
): string => {
  const name = filename?.trim() || "file";
  const type = mediaType?.trim() || "application/octet-stream";
  return `[Attached: ${name} (${type})]`;
};

const messageAttachments = (message: RefinePromptMessage | undefined): string[] => {
  if (!message) return [];
  const markers = new Set<string>();
  for (const part of message.parts ?? []) {
    if (part.type === "file" || part.type === "image") {
      markers.add(attachmentMarker(part.filename, part.mediaType));
    }
  }
  for (const textFile of message.metadata?.textFiles ?? []) {
    markers.add(attachmentMarker(textFile.filename, textFile.mediaType));
  }
  return [...markers];
};

const messageText = (message: RefinePromptMessage): string => {
  const text = (message.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
  const attachments = messageAttachments(message);
  if (attachments.length === 0) return text;
  return [text, ...attachments].filter((part) => part.trim().length > 0).join("\n");
};

const formatChatHistory = (messages: RefinePromptMessage[]): string =>
  messages
    .map((message) => {
      const content = messageText(message).trim();
      if (!content) return null;
      const role =
        message.role === "user"
          ? "User"
          : message.role === "assistant"
            ? "Assistant"
            : message.role;
      return `${role}: ${content}`;
    })
    .filter((line): line is string => line !== null)
    .join("\n");

const formatContext = ({
  contextHint,
  projectTitle,
}: {
  contextHint?: string;
  projectTitle?: string;
}): string => {
  const lines: string[] = [];
  if (projectTitle?.trim()) {
    lines.push(`Project title: ${projectTitle.trim()}`);
  }
  if (contextHint?.trim()) {
    lines.push(contextHint.trim());
  }
  return lines.join("\n");
};

const buildFramedPrompt = ({
  input,
  history,
  context,
  attachments = [],
}: {
  input: string;
  history?: string;
  context?: string;
  attachments?: string[];
}): string => {
  const sections: string[] = [];
  if (history && history.trim().length > 0) {
    sections.push(wrapTag("chat_history", history));
  }
  if (context && context.trim().length > 0) {
    sections.push(wrapTag("context", context));
  }
  const original = [input, ...attachments]
    .filter((part) => part.trim().length > 0)
    .join("\n");
  sections.push(wrapTag("original_prompt", original));
  return sections.join("\n\n");
};

export async function refinePrompt({
  input,
  messages,
  draftMessage,
  projectId,
  projectTitle,
  contextHint,
  userId,
  mode = "chat",
}: RefinePromptInput) {
  await warmModelCatalog();
  if (mode === "system-prompt") {
    return refineSystemPrompt({
      input,
      projectId,
      projectTitle,
      contextHint,
      userId,
    });
  }

  if (mode === "coding-agent") {
    return refineCodingAgentPrompt({ input, messages, contextHint });
  }

  return refineChatPrompt({
    input,
    messages,
    draftMessage,
    contextHint,
  });
}

async function refineCodingAgentPrompt({
  input,
  messages = [],
  contextHint,
}: Pick<RefinePromptInput, "input" | "messages" | "contextHint">) {
  const history = formatChatHistory(
    (messages ?? [])
      .filter(
        (message) => message.role === "user" || message.role === "assistant",
      )
      .slice(-MAX_CODING_AGENT_HISTORY_MESSAGES),
  );
  const metaPrompt =
    history.length > 0
      ? codingAgentContinuationMetaPrompt
      : codingAgentMetaPrompt;

  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: metaPrompt,
    prompt: buildFramedPrompt({
      input,
      history,
      context: contextHint,
    }),
  });

  return text;
}

async function refineChatPrompt({
  input,
  messages = [],
  draftMessage,
  contextHint,
}: Pick<
  RefinePromptInput,
  "input" | "messages" | "draftMessage" | "contextHint"
>) {
  const history = formatChatHistory(messages ?? []);
  const metaPrompt =
    history.length > 0 ? continuationMetaPrompt : initialMetaPrompt;
  const draftAttachments = messageAttachments(draftMessage);

  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: metaPrompt,
    prompt: buildFramedPrompt({
      input,
      history,
      context: contextHint,
      attachments: draftAttachments,
    }),
  });

  return text;
}

async function refineSystemPrompt({
  input,
  projectId,
  projectTitle,
  contextHint,
  userId,
}: Pick<
  RefinePromptInput,
  "input" | "projectId" | "projectTitle" | "contextHint" | "userId"
>) {
  const hasDocuments = projectId ? await projectHasResources(projectId) : false;
  let ragCalled = false;

  const { text } = await generateText({
    ...inferenceKit.languageModel("reasoning-default"),
    instructions: systemMetaPrompt,
    prompt: buildFramedPrompt({
      input,
      context: formatContext({ contextHint, projectTitle }),
    }),
    ...(hasDocuments
      ? {
          stopWhen: isStepCount(3),
          tools: ragFactory({
            projectId,
            userId,
          }),
          activeTools: [],
          prepareStep: async () => {
            if (!ragCalled) {
              ragCalled = true;
              return {
                activeTools: [RAG_TOOL],
                toolChoice: { type: "tool" as const, toolName: RAG_TOOL },
              };
            }
          },
        }
      : {}),
  });

  return text;
}
