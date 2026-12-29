"use client";

import { useState } from "react";
import { Edit } from "lucide-react";
import { AgentCodeChat } from "./agent-code-chat";
import { FileBrowserEntryButton } from "./file-browser/file-browser-entry-button";
import { CodingAgentSessionIdsProvider } from "./session-ids-context";
import { PendingCommentsProvider } from "./comments/pending-comments-provider";
import type { ThinkingLevel } from "@/lib/features/foundation-model/config";
import { sessionTitle } from "@/lib/features/code/session-title";
import { useSidebarContext } from "@/app/providers";
import { Header } from "@/components/layout/header/header";
import { HeaderTitle } from "@/components/layout/header/header-title";
import { Logo } from "@/components/layout/header/logo";
import { ThemeToggle } from "@/components/layout/header/theme-toggle";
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
  const { refreshSessions } = useSidebarContext();
  // A brand-new session has no stored label until its first turn, so the
  // header names it after the prompt as soon as there is one.
  const [firstPromptLabel, setFirstPromptLabel] = useState<string | null>(null);
  const label = bootstrap?.label ?? firstPromptLabel;

  return (
    <CodingAgentSessionIdsProvider project={project} sessionId={sessionId}>
      <PendingCommentsProvider sessionId={sessionId}>
      <Header.Container>
        <Header.Left>
          <Logo />
          <HeaderTitle context={project}>
            {label ? sessionTitle(label) : "New session"}
          </HeaderTitle>
        </Header.Left>
        <Header.Right>
          <FileBrowserEntryButton project={project} sessionId={sessionId} />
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
            <Edit />
          </Button>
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
          model={{
            id: "coding-agent-model",
            selected: modelId,
            available: availableModels,
            onSelect: setModelId,
            isLoading: isLoadingModel,
          }}
          onFirstPrompt={setFirstPromptLabel}
          onSessionActivity={refreshSessions}
        />
      </Main>
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>
  );
};
