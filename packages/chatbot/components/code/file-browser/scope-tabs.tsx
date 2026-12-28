"use client";

import Link from "next/link";
import type { FileBrowserScope } from "@/lib/features/code/file-browser/types";
import { cn } from "@/lib/utils/helpers";

const TABS: { id: FileBrowserScope; label: string }[] = [
  { id: "uncommitted", label: "Uncommitted" },
  { id: "tree", label: "All files" },
];

export interface ScopeTabsProps {
  scope: FileBrowserScope;
  /** Builds the canonical URL for switching to a scope. */
  hrefForScope: (scope: FileBrowserScope) => string;
  disabledScopes?: FileBrowserScope[];
  disabledReason?: string;
}

export const ScopeTabs: React.FC<ScopeTabsProps> = ({
  scope,
  hrefForScope,
  disabledScopes = [],
  disabledReason,
}) => (
  <div
    role="tablist"
    aria-label="File browser scope"
    className="flex flex-1 gap-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 p-1"
  >
    {TABS.map((tab) => {
      const disabled = disabledScopes.includes(tab.id);
      const className = cn(
        "flex-1 min-h-9 rounded-md px-2 text-sm font-medium transition-colors cursor-pointer",
        "flex items-center justify-center",
        scope === tab.id
          ? "bg-white dark:bg-zinc-600 shadow-sm"
          : "text-zinc-500 dark:text-zinc-400",
        disabled && "opacity-40 cursor-not-allowed",
      );
      return disabled ? (
        <button
          key={tab.id}
          role="tab"
          type="button"
          aria-selected={scope === tab.id}
          disabled
          title={disabledReason}
          className={className}
        >
          {tab.label}
        </button>
      ) : (
        <Link
          key={tab.id}
          role="tab"
          href={hrefForScope(tab.id)}
          aria-selected={scope === tab.id}
          className={className}
        >
          {tab.label}
        </Link>
      );
    })}
  </div>
);
