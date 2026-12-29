import { cn } from "@/lib/utils/helpers";

/** Compact tabs that switch the view in place, as buttons or as links. */
export const segmentedListClass =
  "inline-flex gap-0.5 rounded-lg bg-secondary-accent p-0.5";

export const segmentedTabClass = (isActive: boolean): string =>
  cn(
    "flex h-8 cursor-pointer items-center justify-center rounded-md px-3.5 text-sm whitespace-nowrap transition-colors",
    isActive
      ? "bg-background font-medium text-foreground dark:bg-ring/40"
      : "text-muted-foreground hover:text-foreground",
  );
