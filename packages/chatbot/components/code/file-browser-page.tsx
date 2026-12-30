"use client";

import { Suspense } from "react";
import type { CommentThread } from "coding-agent/protocol";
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
  /** Comment Threads projected from the Worker snapshot during SSR. */
  initialCommentThreads?: readonly CommentThread[];
  /** Whether the session has a Turn running right now (snapshot.running). */
  initialRunning?: boolean;
  /** Thread ids included in that running Turn. */
  initialActiveTurnThreadIds?: readonly string[];
}

export const FileBrowserPage: React.FC<FileBrowserPageProps> = ({
  project,
  sessionId,
  initialLocation,
  capabilitiesProfile,
  initialCommentThreads,
  initialRunning,
  initialActiveTurnThreadIds,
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
              <FileBrowserView
                initialLocation={initialLocation}
                initialCommentThreads={initialCommentThreads}
                initialRunning={initialRunning}
                initialActiveTurnThreadIds={initialActiveTurnThreadIds}
              />
            </Suspense>
          </div>
        </Main>
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>
  </SessionCapabilitiesProvider>
);
