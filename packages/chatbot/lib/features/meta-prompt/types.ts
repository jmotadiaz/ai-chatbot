export type RefinePromptMode = "chat" | "coding-agent" | "system-prompt";

export interface RefinePromptMessagePart {
  type: string;
  text?: string;
  filename?: string;
  mediaType?: string;
}

export interface RefinePromptTextFile {
  filename?: string;
  mediaType?: string;
  content?: string;
}

export interface RefinePromptMessage {
  role: string;
  parts?: RefinePromptMessagePart[];
  metadata?: {
    textFiles?: RefinePromptTextFile[];
  };
}

export interface RefinePromptInput {
  input: string;
  messages?: RefinePromptMessage[];
  draftMessage?: RefinePromptMessage;
  mode?: RefinePromptMode;
  projectId?: string;
  projectTitle?: string;
  contextHint?: string;
  userId: string;
}
