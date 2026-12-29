import { cn } from "@/lib/utils/helpers";

/**
 * Shared comment treatments across Markdown preview, Agent response and raw
 * code views. Keeping them here stops surfaces from drifting apart.
 */
export function commentableBlockClass(
  hasComment: boolean,
  isSelected: boolean,
): string {
  return cn(
    "group relative -mx-3 rounded-lg border border-transparent px-3 py-2 pr-10 transition-colors focus-visible:border-ring focus-visible:outline-none",
    hasComment && "bg-blue-500/10",
    isSelected && "border-ring",
  );
}

export function commentMarkerClass(
  hasComment: boolean,
  isSelected: boolean,
): string {
  return cn(
    "absolute right-1.5 top-2 z-10 cursor-pointer rounded-md p-1.5 text-muted-foreground opacity-0 transition-all hover:bg-secondary-accent hover:text-foreground group-hover:opacity-100 group-focus-visible:opacity-100 focus-visible:opacity-100",
    hasComment &&
      "text-blue-700 opacity-100 dark:text-blue-300",
    isSelected &&
      "bg-secondary-accent opacity-100",
  );
}

export function commentRowClass(
  hasComment: boolean,
  isSelected?: boolean,
): string {
  return cn(
    "transition-colors",
    hasComment && "bg-blue-500/10",
    isSelected && "bg-secondary-accent",
  );
}

export const COMMENTED_CODE_LINE_CLASSES = [
  "bg-blue-500/10 shadow-[inset_2px_0] shadow-blue-600 dark:shadow-blue-300",
] as const;

export const SELECTED_CODE_LINE_CLASSES = ["bg-secondary-accent"] as const;
