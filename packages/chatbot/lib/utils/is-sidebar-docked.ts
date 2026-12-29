/**
 * From `lg` up the sidebar sits next to the content instead of covering it, so
 * navigating must not close it. Matches the `lg:` breakpoint of the layout.
 */
export function isSidebarDocked(): boolean {
  return window.matchMedia?.("(min-width: 64rem)").matches ?? false;
}
