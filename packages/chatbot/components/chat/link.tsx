"use client";
import NextLink from "next/link";
import type { ComponentProps } from "react";
import React from "react";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils/helpers";
import { useSidebarContext } from "@/app/providers";
import { isSidebarDocked } from "@/lib/utils/is-sidebar-docked";

type LinkProps = Omit<ComponentProps<typeof NextLink>, "onNavigate"> & { onNavigate?: (e: { preventDefault: () => void }) => void };

const ChatLink: React.FC<LinkProps> = ({ onNavigate, className, ...props }) => {
  const { setShowSidebar } = useSidebarContext();
  const pathname = usePathname();
  const toPath =
    typeof props.href === "string" ? props.href : props.href?.pathname;
  const handleNavigate: NonNullable<LinkProps["onNavigate"]> = (e) => {
    if (toPath === pathname && !isSidebarDocked()) {
      setShowSidebar(false);
    }
    onNavigate?.(e);
  };

  return (
    <NextLink
      {...props}
      className={cn("cursor-pointer", className)}
      onNavigate={handleNavigate}
    />
  );
};

export default ChatLink;
