"use client";

import { useState } from "react";
import { Edit } from "lucide-react";
import { AgentCodeChat } from "./agent-code-chat";
import { FileBrowserEntryButton } from "./file-browser/file-browser-entry-button";
import { CodingAgentSessionIdsProvider } from "./session-ids-context";
import { PendingCommentsProvider } from "./comments/pending-comments-provider";
import type { ThinkingLevel, chatModelId  } from "@/lib/features/foundation-model/config";
import { Header } from "@/components/layout/header/header";
import { Logo } from "@/components/layout/header/logo";
import { ThemeToggle } from "@/components/layout/header/theme-toggle";
import {
  ModelPickerLoading,
  ModelPickerSelector,
} from "@/components/chat/model-picker";
import { Button } from "@/components/ui/button";
import { Main } from "@/components/ui/main";
import { useCodingAgentSessionCapabilities } from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import { useCreateCodingAgentSession } from "@/lib/features/code/hooks/use-create-coding-agent-session";
import type { CodingAgentBootstrap } from "@/lib/features/code/types";

/** What the UI needs to know about a picker model's reasoning. */
export interface ModelThinking {
  levels: ThinkingLevel[];
  defaultLevel: ThinkingLevel | undefined;
}

export interface AgentCodeChatLayoutProps {
  project: string;
  sessionId: string;
  availableModels: string[];
  modelThinking: ReadonlyMap<string, ModelThinking>;
  /** What the server render resolved; each null field falls back to CSR. */
  bootstrap?: CodingAgentBootstrap;
}

export const AgentCodeChatLayout: React.FC<AgentCodeChatLayoutProps> = ({
  project,
  sessionId,
  availableModels,
  modelThinking,
  bootstrap,
}) => {
  const capabilities = useCodingAgentSessionCapabilities({
    sessionId,
    bootstrap,
    fallbackModelId: availableModels[0] ?? "",
    defaultLevelForModel: (modelId) => modelThinking.get(modelId)?.defaultLevel,
  });
  const { modelId, setModelId, isLoadingModel } = capabilities;
  const { isCreatingSession, createNewSession } =
    useCreateCodingAgentSession({
      project,
      modelId: modelId ?? "",
    });
  // Ticket 03: the model snapshot applies at turn start, so the picker
  // locks while a turn runs (no tooltip; it simply applies next turn).
  // The running state lives in AgentCodeChat's hook and travels up here.
  const [isTurnRunning, setIsTurnRunning] = useState(false);

  return (
    <CodingAgentSessionIdsProvider project={project} sessionId={sessionId}>
      <PendingCommentsProvider sessionId={sessionId}>
      <Header.Container>
        <Header.Left>
          <Logo />
          <Button
            variant="icon"
            size="icon"
            type="button"
            aria-label="New coding agent session"
            title="New coding agent session"
            isLoading={isCreatingSession}
            onClick={() => {
              void createNewSession();
            }}
          >
            <Edit size={18} />
          </Button>
          <FileBrowserEntryButton project={project} sessionId={sessionId} />
          {isLoadingModel ? (
            <ModelPickerLoading />
          ) : (
            <ModelPickerSelector
              id="coding-agent-model"
              selectedModel={modelId as chatModelId}
              setSelectedModel={setModelId as (m: chatModelId) => void}
              models={availableModels as chatModelId[]}
              dropdownVariant="responsive-bottom-right"
              disabled={isTurnRunning}
            />
          )}
        </Header.Left>
        <Header.Right>
          <ThemeToggle />
        </Header.Right>
      </Header.Container>
      <Main>
        <AgentCodeChat
          project={project}
          sessionId={sessionId}
          modelId={modelId ?? ""}
          modelThinking={modelThinking}
          capabilities={capabilities}
          initialSnapshot={bootstrap?.snapshot ?? null}
          onTurnRunningChange={setIsTurnRunning}
        />
      </Main>
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>
  );
};
