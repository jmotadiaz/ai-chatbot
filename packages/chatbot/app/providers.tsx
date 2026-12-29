"use client";

import { MotionConfig } from "motion/react";
import React, {
  useCallback,
  useContext,
  useMemo,
  useState,
  createContext,
  useEffect,
} from "react";
import { SessionProvider } from "next-auth/react";
import { ThemeProvider as NextThemeProvider } from "next-themes";
const ThemeProvider = NextThemeProvider as React.ComponentType<{
  attribute?: string;
  enableSystem?: boolean;
  defaultTheme?: string;
  children?: React.ReactNode;
}>;
import { usePathname } from "next/navigation";
import { ThemeColorManager } from "@/components/theme-color-manager";
import { isSidebarDocked } from "@/lib/utils/is-sidebar-docked";
import type { CodingAgentSessionListing } from "@/lib/features/code/types";

interface ProvidersProps {
  children: React.ReactNode;
}

export const Providers: React.FC<ProvidersProps> = ({ children }) => {
  return (
    <SessionProvider>
      <ThemeProvider
        attribute="data-color-mode"
        enableSystem
        defaultTheme="system"
      >
        <ThemeColorManager />
        <MotionConfig reducedMotion="user">{children}</MotionConfig>
      </ThemeProvider>
    </SessionProvider>
  );
};

/**
 * What the docked sidebar carries from one page to the next. Every page mounts
 * its own sidebar, so without this it would blank out and lose its place on
 * each navigation.
 */
export interface SidebarMemory {
  /** Last rendered content, shown while the next page loads. */
  content: React.ReactNode;
  scrollTop: number;
  sessions: Record<string, CodingAgentSessionListing[]>;
}

const createSidebarMemory = (): SidebarMemory => ({
  content: null,
  scrollTop: 0,
  sessions: {},
});

export interface SidebarContext {
  showSidebar: boolean;
  setShowSidebar: (showSidebar: boolean) => void;
  toggleSidebar: () => void;
  readMemory: () => SidebarMemory;
  updateMemory: (patch: Partial<SidebarMemory>) => void;
  /** Bumped by `refreshSessions`; the session list reloads when it changes. */
  sessionsVersion: number;
  refreshSessions: () => void;
}

const sidebarContext = createContext<SidebarContext>({
  showSidebar: false,
  setShowSidebar: () => {},
  toggleSidebar: () => {},
  readMemory: createSidebarMemory,
  updateMemory: () => {},
  sessionsVersion: 0,
  refreshSessions: () => {},
});

export const SidebarProvider: React.FC<ProvidersProps> = ({ children }) => {
  const [showSidebar, setShowSidebar] = useState(false);
  const toggleSidebar = useCallback(() => {
    setShowSidebar((prev) => !prev);
  }, []);

  const [sessionsVersion, setSessionsVersion] = useState(0);
  const refreshSessions = useCallback(() => {
    setSessionsVersion((version) => version + 1);
  }, []);

  const [memory] = useState(() => {
    let current = createSidebarMemory();
    return {
      readMemory: () => current,
      updateMemory: (patch: Partial<SidebarMemory>) => {
        current = { ...current, ...patch };
      },
    };
  });

  const pathname = usePathname();

  useEffect(() => {
    if (!isSidebarDocked()) setShowSidebar(false);
  }, [pathname]);

  const value = useMemo(
    () => ({
      showSidebar,
      setShowSidebar,
      toggleSidebar,
      sessionsVersion,
      refreshSessions,
      ...memory,
    }),
    [showSidebar, toggleSidebar, sessionsVersion, refreshSessions, memory],
  );

  return (
    <sidebarContext.Provider value={value}>{children}</sidebarContext.Provider>
  );
};

export const useSidebarContext = () => useContext(sidebarContext);
