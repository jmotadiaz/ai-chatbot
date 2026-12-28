"use client";

import { Fragment } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils/helpers";

export interface BreadcrumbsProps {
  crumbs: { label: string; href: string }[];
  /**
   * When a file is open, its name is shown as the active leaf crumb and every
   * folder crumb (including the containing folder) stays navigable so tapping
   * one closes the file and lands in that folder.
   */
  activeFileName?: string | null;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  crumbs,
  activeFileName,
}) => {
  const hasFile = Boolean(activeFileName);
  return (
    <nav
      aria-label="Current folder"
      className="flex items-center overflow-x-auto scrollbar-none whitespace-nowrap px-2 border-b border-zinc-200 dark:border-zinc-800"
    >
      {crumbs.map((crumb, idx) => {
        // With a file open, the file is the active leaf, so no folder crumb is
        // "last" — they all navigate.
        const isLast = !hasFile && idx === crumbs.length - 1;
        const className = cn(
          "min-h-11 px-1.5 text-sm",
          isLast
            ? "font-semibold cursor-default"
            : "cursor-pointer text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200",
        );
        return (
          <Fragment key={`${idx}-${crumb.label}`}>
            {idx > 0 && (
              <ChevronRight
                size={14}
                className="shrink-0 text-zinc-400 dark:text-zinc-500"
              />
            )}
            {isLast ? (
              <span className={cn("flex items-center", className)}>
                {crumb.label}
              </span>
            ) : (
              <Link href={crumb.href} className={cn("flex items-center", className)}>
                {crumb.label}
              </Link>
            )}
          </Fragment>
        );
      })}
      {hasFile && (
        <Fragment>
          <ChevronRight
            size={14}
            className="shrink-0 text-zinc-400 dark:text-zinc-500"
          />
          <span className="flex min-h-11 items-center px-1.5 text-sm font-semibold">
            {activeFileName}
          </span>
        </Fragment>
      )}
    </nav>
  );
};
