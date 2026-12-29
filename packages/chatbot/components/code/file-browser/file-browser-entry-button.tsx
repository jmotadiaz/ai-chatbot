"use client";

import Link from "next/link";
import { FolderTree } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils/helpers";

export interface FileBrowserEntryButtonProps {
  project: string;
  sessionId: string;
}

export const FileBrowserEntryButton: React.FC<FileBrowserEntryButtonProps> = ({
  project,
  sessionId,
}) => (
  <Link
    href={`/agent/code/${project}/${sessionId}/files`}
    aria-label="Browse project files"
    title="Browse project files"
    className={cn(
      buttonVariants({ variant: "icon", size: "icon" }),
      "gap-2 font-normal lg:w-auto lg:px-2.5",
    )}
  >
    <FolderTree />
    <span className="hidden lg:inline">Files</span>
  </Link>
);
