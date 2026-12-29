"use client";

import { Suspense } from "react";
import { FileBrowserHeader } from "./file-browser/file-browser-header";
import { FileBrowserView } from "./file-browser/file-browser-view";
import { CodingAgentSessionIdsProvider } from "./session-ids-context";
import { PendingCommentsProvider } from "./comments/pending-comments-provider";
import type { FileBrowserLocation } from "@/lib/features/code/file-browser/file-links";
import {
  capabilitiesDataFromProfile,
  EMPTY_SESSION_CAPABILITIES,
  SessionCapabilitiesProvider,
} from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import type { CodingAgentCapabilities } from "@/lib/features/code/types";
import { Header } from "@/components/layout/header/header";
import { Logo } from "@/components/layout/header/logo";
import { ThemeToggle } from "@/components/layout/header/theme-toggle";
import { Main } from "@/components/ui/main";

export interface FileBrowserPageProps {
  project: string;
  sessionId: string;
  /** Normalized query location parsed by the server render. */
  initialLocation?: FileBrowserLocation;
  /**
   * The session's metadata profile, resolved by this page's server render
   * with the same bridge readers the chat page uses; it travels to the
   * Markdown-to-session modal so opening it never re-asks the server.
   */
  capabilitiesProfile?: CodingAgentCapabilities | null;
}

export const FileBrowserPage: React.FC<FileBrowserPageProps> = ({
  project,
  sessionId,
  initialLocation,
  capabilitiesProfile,
}) => (
  <SessionCapabilitiesProvider
    value={
      capabilitiesProfile
        ? capabilitiesDataFromProfile(capabilitiesProfile)
        : EMPTY_SESSION_CAPABILITIES
    }
  >
    <CodingAgentSessionIdsProvider project={project} sessionId={sessionId}>
      <PendingCommentsProvider sessionId={sessionId}>
        <Header.Container>
          <Header.Left>
            <Logo />
            <FileBrowserHeader
              project={project}
              sessionId={sessionId}
              initialLocation={initialLocation}
            />
          </Header.Left>
          <Header.Right>
            <ThemeToggle />
          </Header.Right>
        </Header.Container>
        <Main>
          <div className="h-full pt-14">
            <Suspense fallback={null}>
              <FileBrowserView initialLocation={initialLocation} />
            </Suspense>
          </div>
        </Main>
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>
  </SessionCapabilitiesProvider>
);
