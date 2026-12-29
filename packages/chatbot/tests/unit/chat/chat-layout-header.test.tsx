/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatProviderProps } from "@/components/chat/provider";

vi.mock("@/components/chat/shell", () => ({
  ChatShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/components/chat/chat", () => ({
  default: () => <div data-testid="chat-content" />,
}));
vi.mock("@/components/layout/header/logo", () => ({
  Logo: () => <button type="button" aria-label="Toggle sidebar" />,
}));
vi.mock("@/components/layout/header/theme-toggle", () => ({
  ThemeToggle: () => <button type="button" aria-label="Toggle Dark Mode" />,
}));
vi.mock("@/components/chat/menu", () => ({
  ActiveChatMenu: () => <button type="button" aria-label="Chat menu" />,
}));
vi.mock("@/components/chat/new", () => ({
  NewChatHeader: () => <button type="button" aria-label="New chat" />,
}));

import { ChatLayout } from "@/app/(chat)/chat-layout";

afterEach(cleanup);

describe("ChatLayout header", () => {
  it("keeps only the sidebar logo on the left and chat actions on the right", async () => {
    const tree = await ChatLayout({
      chatConfig: {
        selectedModel: "basicChat",
      } as unknown as Omit<ChatProviderProps, "children">,
    });
    render(tree);

    const headerContent = screen.getByTestId("header-container").firstElementChild!;
    const [left, right] = Array.from(headerContent.children);
    const newChat = screen.getByLabelText("New chat");

    expect(left.contains(screen.getByLabelText("Toggle sidebar"))).toBe(true);
    expect(left.contains(newChat)).toBe(false);
    expect(left.querySelector('[role="combobox"]')).toBeNull();
    expect(right.contains(screen.getByLabelText("Chat menu"))).toBe(true);
    expect(right.contains(newChat)).toBe(true);
    expect(right.contains(screen.getByLabelText("Toggle Dark Mode"))).toBe(true);
  });
});
