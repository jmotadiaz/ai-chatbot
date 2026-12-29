import type { CodingAgentSessionListing } from "./types";

/**
 * Reads through a route instead of a Server Action: the sidebar reloads this
 * list on every page, and Next.js runs actions in the same queue as
 * navigations, so one still in flight could send the user back to the page
 * they had just left.
 */
export async function fetchRecentSessions(input: {
  project: string;
  limit: number;
}): Promise<CodingAgentSessionListing[]> {
  const params = new URLSearchParams({
    project: input.project,
    limit: String(input.limit),
  });
  const response = await fetch(`/api/agent/code/sessions?${params}`);
  if (!response.ok) {
    throw new Error(`Failed to load sessions: ${response.status}`);
  }
  const sessions = (await response.json()) as Array<
    Omit<CodingAgentSessionListing, "updatedAt"> & { updatedAt: string }
  >;
  return sessions.map((session) => ({
    ...session,
    updatedAt: new Date(session.updatedAt),
  }));
}
