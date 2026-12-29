import { randomUUID } from "crypto";
import { test, expect } from "../fixtures";
import { ChatPage } from "./pages/chat";

import type { Chat } from "@/lib/infrastructure/db/schema";

// This suite keeps the browser-only risks of the sidebar: clicking through to a
// chat (Next.js routing and page lifecycle), the visibility toggle's layout
// change, the delete menu/modal interaction and the rendered pin order. The
// ordering, pin and ownership rules are covered socially by
// tests/unit/chat/sidebar/sidebar-chats-and-pin.test.ts; a unit test would omit
// the routing, the layout and the menu interaction.
test.describe("Chat Sidebar", () => {
  let createdChats: Chat[];
  // Use unique titles to prevent collisions with worker-shared user
  const chatTitle1 = `Sidebar Chat 1 - ${randomUUID().slice(0, 8)}`;
  const chatTitle2 = `Sidebar Chat 2 - ${randomUUID().slice(0, 8)}`;

  test.beforeEach(async ({ db }) => {
    const chats = [
      {
        title: chatTitle1,
        messages: [{ role: "user" as const, content: "Hello" }],
      },
      {
        title: chatTitle2,
        messages: [{ role: "user" as const, content: "Hi" }],
      },
    ];
    createdChats = await db.addChats(chats);
  });

  test("should navigate between chats", async ({ page }) => {
    const chatPage = new ChatPage(page);
    const chat1 = createdChats[0];

    await chatPage.goto(chat1.id);
    await expect.soft(chatPage.chat.container.getByText("Hello")).toBeVisible();

    await chatPage.header.toggleSidebar();
    await chatPage.sidebar.clickChatByTitle(chatTitle2);
    await expect.soft(chatPage.chat.container.getByText("Hi")).toBeVisible();
  });

  test("should display the chat list", async ({ page }) => {
    const chatPage = new ChatPage(page);
    await chatPage.goto();
    await chatPage.header.toggleSidebar();
    await expect
      .soft(chatPage.sidebar.getChatItemByTitle(chatTitle1))
      .toBeVisible();
    await expect
      .soft(chatPage.sidebar.getChatItemByTitle(chatTitle2))
      .toBeVisible();
  });

  test("should toggle the sidebar visibility", async ({ page }) => {    const chatPage = new ChatPage(page);
    await chatPage.goto();

    await expect.soft(chatPage.sidebar.container).not.toBeVisible();

    await chatPage.header.toggleSidebar();
    await expect.soft(chatPage.sidebar.container).toBeVisible();

    await chatPage.sidebar.close();
    await expect.soft(chatPage.sidebar.container).not.toBeVisible();
  });

  test("should delete a chat when the delete button is clicked", async ({
    page,
  }) => {
    const chatPage = new ChatPage(page);
    await chatPage.goto();
    await chatPage.header.toggleSidebar();
    await chatPage.sidebar.deleteChat(chatTitle1);
    await expect
      .soft(chatPage.sidebar.getChatItemByTitle(chatTitle1))
      .not.toBeAttached();
  });

  // This test needs a real browser because it verifies the routing the design
  // settled: the section-header actions are global (always `/`, never the
  // current context) and the temporary one carries `chatType=temporary`.
  test("should start a new chat and a new temporary chat regardless of the current chat", async ({
    page,
  }) => {
    const chatPage = new ChatPage(page);
    await chatPage.goto(createdChats[0]!.id);
    await chatPage.header.toggleSidebar();

    await chatPage.sidebar.newChatLink.click();
    await expect.soft(page).toHaveURL("/");

    // Docked on desktop: navigating leaves it open.
    await chatPage.sidebar.newTemporaryChatLink.click();
    await expect.soft(page).toHaveURL("/?chatType=temporary");
  });

  test("should sort pinned chats to top", async ({ page, db }) => {
    const olderPinnedChat = {
      title: "Older Pinned Chat",
      pinned: true,
      updatedAt: new Date(Date.now() - 1000000), // Older
      messages: [{ role: "user" as const, content: "Hello" }],
    };
    const newerUnpinnedChat = {
      title: "Newer Unpinned Chat",
      pinned: false,
      updatedAt: new Date(Date.now()), // Newer
      messages: [{ role: "user" as const, content: "Hi" }],
    };

    await db.addChats([olderPinnedChat, newerUnpinnedChat]);

    const chatPage = new ChatPage(page);
    await chatPage.goto();
    await chatPage.header.toggleSidebar();

    // Verify order: Older Pinned first, then Newer Unpinned
    // We need to get all chat items and check their order
    const items = await chatPage.sidebar.chatList
      .getByRole("listitem")
      .allTextContents();

    // Check if at least these two exist and are in correct relative order
    const newerIndex = items.findIndex((t) =>
      t.includes("Newer Unpinned Chat")
    );
    const olderIndex = items.findIndex((t) => t.includes("Older Pinned Chat"));

    expect(newerIndex).not.toBe(-1);
    expect(olderIndex).not.toBe(-1);
    expect(olderIndex).toBeLessThan(newerIndex);
  });
});
