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
    hasComment && "border-border bg-muted/40",
    isSelected && "border-ring/50 bg-muted/60",
  );
}

export function commentMarkerClass(
  hasComment: boolean,
  isSelected: boolean,
): string {
  return cn(
    "absolute right-1.5 top-2 z-10 cursor-pointer rounded-md border border-border bg-background p-1 text-muted-foreground opacity-0 shadow-xs transition-all hover:border-ring hover:text-foreground group-hover:opacity-100 group-focus-visible:opacity-100 focus-visible:opacity-100",
    hasComment &&
      "border-border bg-muted text-foreground opacity-100",
    isSelected &&
      "border-ring bg-muted text-foreground opacity-100 ring-2 ring-ring/20",
  );
}

export function commentRowClass(
  hasComment: boolean,
  isSelected?: boolean,
): string {
  return cn(
    "transition-colors",
    hasComment && "bg-muted/50",
    isSelected && "bg-muted/80",
  );
}

export const COMMENTED_CODE_LINE_CLASSES = ["bg-muted/50"] as const;

export const SELECTED_CODE_LINE_CLASSES = ["bg-muted/80"] as const;
