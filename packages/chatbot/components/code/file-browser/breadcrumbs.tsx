"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils/helpers";

export interface BreadcrumbsProps {
  crumbs: { label: string; href: string }[];
  /**
   * When a file is open, its name is shown as the active leaf crumb and every
   * folder crumb (including the containing folder) stays navigable so tapping
   * one closes the file and lands in that folder. Phones keep only the name.
   */
  activeFileName?: string | null;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  crumbs,
  activeFileName,
}) => {
  const folders = activeFileName ? crumbs : crumbs.slice(0, -1);
  const current = activeFileName ?? crumbs.at(-1)?.label;
  return (
    <nav
      aria-label="Current folder"
      className="flex min-w-0 items-center overflow-x-auto px-2 text-sm whitespace-nowrap scrollbar-none"
    >
      {folders.map((crumb) => (
        <span
          key={crumb.href}
          className={cn(
            "flex shrink-0 items-center",
            activeFileName && "max-lg:hidden",
          )}
        >
          <Link
            href={crumb.href}
            className="flex min-h-9 items-center text-muted-foreground transition-colors hover:text-foreground"
          >
            {crumb.label}
          </Link>
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="mx-1.5 shrink-0 text-muted-foreground"
          />
        </span>
      ))}
      <span
        aria-current="page"
        className="flex min-h-9 min-w-0 items-center font-medium"
      >
        <span className="truncate">{current}</span>
      </span>
    </nav>
  );
};
