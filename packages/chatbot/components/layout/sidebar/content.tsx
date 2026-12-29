"use client";

import { useLayoutEffect, useRef } from "react";
import { useSidebarContext } from "@/app/providers";

interface SidebarContentProps {
  children: React.ReactNode;
}

export const SidebarContent = ({ children }: SidebarContentProps) => {
  const { readMemory, updateMemory } = useSidebarContext();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = readMemory().scrollTop;
  }, [readMemory]);

  return (
    <div
      ref={ref}
      onScroll={(e) => updateMemory({ scrollTop: e.currentTarget.scrollTop })}
      className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-4 scrollbar-custom"
    >
      {children}
    </div>
  );
};
