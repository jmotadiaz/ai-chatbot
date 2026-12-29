"use client";

import { useSidebarContext } from "@/app/providers";
import { Main } from "@/components/ui/main";

/** Makes room for the docked sidebar; `group/shell` lets the header follow. */
export const AppShell: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { showSidebar } = useSidebarContext();
  return (
    <Main
      data-sidebar={showSidebar ? "open" : "closed"}
      className="group/shell transition-[padding] duration-300 lg:data-[sidebar=open]:pl-72"
    >
      {children}
    </Main>
  );
};
