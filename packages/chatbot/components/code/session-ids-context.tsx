"use client";

import { createContext, useContext, useMemo } from "react";

export interface CodingAgentSessionIds {
  project: string;
  sessionId: string;
}

const CodingAgentSessionIdsContext =
  createContext<CodingAgentSessionIds | null>(null);

export interface CodingAgentSessionIdsProviderProps {
  project: string;
  sessionId: string;
  children: React.ReactNode;
}

/**
 * Static `{ project, sessionId }` of the conversation currently shown.
 * Deliberately not a store: link builders only need the ids of the view they
 * are rendered in (in the subagent route that is the sub-session id, not the
 * parent session id in the URL params).
 */
export const CodingAgentSessionIdsProvider: React.FC<
  CodingAgentSessionIdsProviderProps
> = ({ project, sessionId, children }) => {
  const value = useMemo(() => ({ project, sessionId }), [project, sessionId]);
  return (
    <CodingAgentSessionIdsContext.Provider value={value}>
      {children}
    </CodingAgentSessionIdsContext.Provider>
  );
};

/**
 * Returns the enclosing conversation ids, or `null` when rendered outside
 * the provider (isolated component tests degrade safely instead of throwing).
 */
export function useCodingAgentSessionIds(): CodingAgentSessionIds | null {
  return useContext(CodingAgentSessionIdsContext);
}
