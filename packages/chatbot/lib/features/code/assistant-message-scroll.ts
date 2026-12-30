/**
 * Shared DOM helpers for scrolling to an assistant response and flashing its
 * highlight ring. Used by "Show in response" (agent conversation and comment
 * thread cards) so both navigation paths behave identically.
 */
export function findAssistantMessageElement(
  messageId: string,
): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-role="assistant"]'),
    ).find((element) => element.getAttribute("data-message-id") === messageId) ??
    null
  );
}

export function scrollToAndHighlightElement(element: HTMLElement): void {
  element.scrollIntoView?.({ behavior: "smooth", block: "center" });
  element.setAttribute("data-highlighted", "true");
  window.setTimeout(() => element.removeAttribute("data-highlighted"), 1600);
}

export function scrollToAssistantMessage(messageId: string): void {
  const target = findAssistantMessageElement(messageId);
  if (target) scrollToAndHighlightElement(target);
}
