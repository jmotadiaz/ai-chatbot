"use client";
import { useEffect } from "react";
import { useSidebarContext } from "@/app/providers";
import { SidebarLogo } from "@/components/layout/header/logo";
import { cn } from "@/lib/utils/helpers";

interface SidebarContainerProps {
  /** Omitted by the `loading.tsx` shells, which keep the previous content. */
  children?: React.ReactNode;
}

export const SidebarContainer = ({ children }: SidebarContainerProps) => {
  const { showSidebar, setShowSidebar, readMemory, updateMemory } =
    useSidebarContext();

  useEffect(() => {
    if (children) updateMemory({ content: children });
  }, [children, updateMemory]);

  return (
    <>
      <div
        aria-hidden="true"
        onClick={() => setShowSidebar(false)}
        className={cn(
          "fixed inset-0 z-40 bg-black/50 transition-[opacity,visibility] duration-300 lg:hidden",
          showSidebar ? "opacity-100" : "invisible opacity-0",
        )}
      />
      {/* Moved with `left`, not a transform: a transformed ancestor would trap
          the fixed confirmation dialogs its rows open. */}
      <aside
        data-testid="sidebar-container"
        aria-label="Sidebar"
        className={cn(
          "fixed inset-y-0 z-40 flex w-72 flex-col border-r border-border bg-card transition-[left,visibility] duration-300",
          showSidebar ? "left-0" : "invisible -left-72",
        )}
      >
        <div className="flex h-14 shrink-0 items-center px-2 lg:px-3">
          <SidebarLogo />
        </div>
        {children ?? readMemory().content}
      </aside>
    </>
  );
};
