"use client";

import Link from "next/link";
import type { FileBrowserScope } from "@/lib/features/code/file-browser/types";
import { segmentedListClass, segmentedTabClass } from "@/components/ui/segmented";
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
    className={cn(segmentedListClass, "w-full sm:w-auto")}
  >
    {TABS.map((tab) => {
      const disabled = disabledScopes.includes(tab.id);
      const className = cn(
        segmentedTabClass(scope === tab.id),
        "flex-1",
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
