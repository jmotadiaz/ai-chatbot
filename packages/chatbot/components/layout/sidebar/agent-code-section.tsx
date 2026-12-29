"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useCollapse } from "react-collapsed";
import { ChevronRight, Plus } from "lucide-react";
import type { ClassNameValue } from "tailwind-merge";
import { useSidebarContext } from "@/app/providers";
import { cn } from "@/lib/utils/helpers";
import { Item } from "@/components/ui/item";
import ChatLink from "@/components/chat/link";
import { SidebarSectionTitle } from "@/components/layout/sidebar/section-title";
import { SidebarRowsLoading } from "@/components/layout/sidebar/rows-loading";
import { createCodingAgentSession } from "@/lib/features/code/actions";
import { fetchRecentSessions } from "@/lib/features/code/session-fetchers";
import type { CodingAgentSessionListing } from "@/lib/features/code/types";
import { sessionTitle } from "@/lib/features/code/session-title";
import { formatAge } from "@/lib/utils/format-relative-date";

/** Sessions shown under an expanded Project; Session History has the rest. */
export const SESSIONS_LIMIT = 10;

const AGENT_ROUTE = /^\/agent\/code\/([^/]+)\/([^/]+)/;

function parseAgentRoute(
  pathname: string,
): { project: string; sessionId: string } | null {
  const match = pathname.match(AGENT_ROUTE);
  if (!match) return null;
  return { project: decodeURIComponent(match[1]), sessionId: match[2] };
}

export interface AgentCodeSectionProps {
  projects: string[];
}

export const AgentCodeSection: React.FC<AgentCodeSectionProps> = ({
  projects,
}) => {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const { readMemory, updateMemory, sessionsVersion } = useSidebarContext();
  const current = parseAgentRoute(pathname);
  const [openProject, setOpenProject] = useState<string | null>(
    current?.project ?? null,
  );
  // Seeded from the previous page's sidebar, then refreshed in the background.
  const [sessionsMap, setSessionsMap] = useState<
    Record<string, CodingAgentSessionListing[]>
  >(() => readMemory().sessions);
  const [loadingProject, setLoadingProject] = useState<string | null>(null);
  const [errorProject, setErrorProject] = useState<string | null>(null);

  const loadSessions = async (project: string) => {
    setLoadingProject(project);
    setErrorProject(null);
    try {
      const sessions = await fetchRecentSessions({
        project,
        limit: SESSIONS_LIMIT,
      });
      setSessionsMap((prev) => ({ ...prev, [project]: sessions }));
      updateMemory({
        sessions: { ...readMemory().sessions, [project]: sessions },
      });
    } catch {
      setErrorProject(project);
    } finally {
      setLoadingProject(null);
    }
  };

  // The route wins: mounting or navigating to a session opens its project and
  // loads its sessions (deep link / navigation between projects). A turn bumps
  // `sessionsVersion`, which is when a new session gets its name.
  useEffect(() => {
    if (!current) return;
    setOpenProject(current.project);
    void loadSessions(current.project);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.project, sessionsVersion]);

  const handleToggle = (project: string) => {
    if (openProject === project) {
      setOpenProject(null);
      return;
    }
    setOpenProject(project);
    if (!sessionsMap[project] && loadingProject !== project) {
      void loadSessions(project);
    }
  };

  const handleNewSession = (project: string) => {
    void (async () => {
      const session = await createCodingAgentSession(project);
      router.push(
        `/agent/code/${encodeURIComponent(project)}/${session.sessionId}`,
      );
    })();
  };

  return (
    <div className="mt-5">
      <SidebarSectionTitle>Coding Agent</SidebarSectionTitle>
      <div role="list">
        {projects.map((project) => (
          <ProjectRow
            key={project}
            project={project}
            isOpen={openProject === project}
            active={current?.project === project}
            currentSessionId={
              current?.project === project ? current.sessionId : undefined
            }
            sessions={sessionsMap[project]}
            loading={loadingProject === project}
            error={errorProject === project}
            onToggle={() => handleToggle(project)}
            onNewSession={() => handleNewSession(project)}
          />
        ))}
      </div>
    </div>
  );
};

interface ProjectRowProps {
  project: string;
  isOpen: boolean;
  active: boolean;
  currentSessionId?: string;
  sessions?: CodingAgentSessionListing[];
  loading: boolean;
  error: boolean;
  onToggle: () => void;
  onNewSession: () => void;
}

const ProjectRow: React.FC<ProjectRowProps> = ({
  project,
  isOpen,
  active,
  currentSessionId,
  sessions,
  loading,
  error,
  onToggle,
  onNewSession,
}) => {
  const { getCollapseProps, getToggleProps } = useCollapse({
    isExpanded: isOpen,
  });

  return (
    <div>
      <Item
        className="h-9 cursor-pointer py-0 pr-1"
        aria-label={project}
        data-testid="agent-project-item"
        data-current={active ? "true" : undefined}
        {...getToggleProps({ onClick: onToggle })}
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
            isOpen && "rotate-90",
          )}
        />
        <span className="flex h-9 min-w-0 flex-1 items-center">
          <span className="truncate">{project}</span>
        </span>
        <button
          type="button"
          aria-label={`New session in ${project}`}
          title={`New session in ${project}`}
          data-testid="agent-new-session"
          className={cn(
            "grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-opacity hover:bg-border hover:text-foreground focus-visible:opacity-100 group-hover/item:opacity-100 pointer-coarse:opacity-100",
            isOpen ? "opacity-100" : "opacity-0",
          )}
          onClick={(e) => {
            e.stopPropagation();
            onNewSession();
          }}
        >
          <Plus size={16} />
        </button>
      </Item>
      <div {...getCollapseProps()}>
        <div className="flex flex-col pb-1">
          {loading && !sessions ? (
            <div className="py-2 pl-9 text-sm text-muted-foreground">
              Loading sessions...
            </div>
          ) : error ? (
            <div className="py-2 pl-9 text-sm text-red-600 dark:text-red-400">
              Could not load the sessions.
            </div>
          ) : sessions ? (
            sessions.length === 0 ? (
              <div className="py-2 pl-9 text-sm text-muted-foreground">
                No sessions yet
              </div>
            ) : (
              <>
                {sessions.map((session) => (
                  <Item
                    key={session.id}
                    className="h-9 py-0 pr-3 pl-9 text-muted-foreground hover:text-foreground data-active:text-foreground"
                    active={session.sessionId === currentSessionId}
                  >
                    <ChatLink
                      href={`/agent/code/${encodeURIComponent(project)}/${encodeURIComponent(session.sessionId)}`}
                      data-testid="agent-session-link"
                      title={session.label ?? undefined}
                      className="flex h-9 min-w-0 flex-1 items-center"
                    >
                      <span className="truncate">
                        {session.label
                          ? sessionTitle(session.label)
                          : session.sessionId}
                      </span>
                    </ChatLink>
                    <time
                      dateTime={session.updatedAt.toISOString()}
                      className="shrink-0 text-xs text-muted-foreground"
                    >
                      {formatAge(session.updatedAt)}
                    </time>
                  </Item>
                ))}
                <ChatLink
                  href={`/agent/code/${encodeURIComponent(project)}/history`}
                  data-testid="agent-sessions-see-all"
                  className="flex h-9 items-center rounded-lg pl-9 text-sm text-muted-foreground transition-colors hover:bg-secondary-accent hover:text-foreground"
                >
                  See all
                </ChatLink>
              </>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
};

export const AgentCodeSectionLoading: React.FC<{
  className?: ClassNameValue;
}> = ({ className }) => {
  return (
    <div className={cn("mt-5", className)}>
      <SidebarSectionTitle>Coding Agent</SidebarSectionTitle>
      <SidebarRowsLoading />
    </div>
  );
};
