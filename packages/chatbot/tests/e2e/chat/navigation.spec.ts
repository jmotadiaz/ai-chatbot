import { test, expect } from "../fixtures";
import { ChatPage } from "./pages/chat";
import type { Chat } from "@/lib/infrastructure/db/schema";

// Helper to get unique message text prefix for a given message number (1-indexed)
const userMessageText = (n: number) => `User message ${n}:`;

// Generate a chat with many messages to enable scrolling
const generateLongChat = () => {
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];

  for (let i = 1; i <= 10; i++) {
    messages.push({
      role: "user",
      content: `${userMessageText(i)} ${"Lorem ipsum dolor sit amet. ".repeat(5)}`,
    });
    messages.push({
      role: "assistant",
      content: `Assistant response ${i}: ${"This is a detailed response to help test scrolling. ".repeat(
        10,
      )}`,
    });
  }

  return messages;
};

const chatWithManyMessages = {
  title: "Long Chat",
  messages: generateLongChat(),
};

const chatWithSingleMessage = {
  title: "Single Message Chat",
  messages: [
    { role: "user" as const, content: "Hello" },
    { role: "assistant" as const, content: "Hi there!" },
  ],
};

// This suite needs a real browser because every case is about scroll
// geometry: the initial anchor, whether a message is inside the viewport, the
// wheel gesture that releases the initial anchor lock, and the prev/next/bottom
// buttons computed from real element positions. A simulated DOM cannot produce
// those measurements; ticket 07 re-enabled the four cases that only needed a
// real wheel gesture.
test.describe("Chat Navigation", () => {
  let longChat: Chat;
  let singleMessageChat: Chat;

  test.beforeEach(async ({ db }) => {
    const chats = await db.addChats([
      chatWithManyMessages,
      chatWithSingleMessage,
    ]);
    longChat = chats[0];
    singleMessageChat = chats[1];
  });

  test.describe("Initial scroll position", () => {
    test("should scroll to last user message when loading existing chat", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render and initial scroll
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });
      await chatPage.chat.navigation.waitForMessageInViewport(
        userMessageText(10),
      );

      // The last user message should be visible
      const isLastVisible =
        await chatPage.chat.navigation.isUserMessageInViewport(
          userMessageText(10),
        );
      expect.soft(isLastVisible).toBe(true);

      // The first user message should NOT be visible (scrolled past)
      const isFirstVisible =
        await chatPage.chat.navigation.isUserMessageInViewport(
          userMessageText(1),
        );
      expect.soft(isFirstVisible).toBe(false);
    });
  });

  test.describe("Previous button", () => {
    test("should not show prev button when first user message is visible", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      // Scroll to top to make first message visible and wait for scroll to stabilize
      await chatPage.chat.navigation.scrollToTop();
      await chatPage.chat.navigation.assertScrollTopLessThan(50);
      await chatPage.chat.navigation.waitForMessageInViewport(
        userMessageText(1),
      );

      // Wait for prev button to disappear (if it was visible)
      await chatPage.chat.navigation.assertPrevButtonHidden();
    });

    test("should show prev button when first user message leaves viewport", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      // Scroll so that message 2 is visible (message 0 leaves viewport)
      await chatPage.chat.navigation.scrollToMessage(userMessageText(3));
      await chatPage.chat.navigation.assertUserMessageInViewport(
        userMessageText(3),
      );
      await chatPage.chat.navigation.assertUserMessageNotInViewport(
        userMessageText(1),
      );

      // Wait for prev button to appear
      await chatPage.chat.navigation.assertPrevButtonVisible();
    });

    test("should navigate to previous user message when clicking prev", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      // Real user input releases the initial scroll anchor.
      await chatPage.chat.navigation.releaseInitialAnchorLock();
      // Aligned to the top, so message 5 is above the viewport whatever the
      // text metrics are.
      await chatPage.chat.navigation.scrollToMessage(userMessageText(6), {
        block: "start",
      });

      // Verify message 6 is visible
      await chatPage.chat.navigation.assertUserMessageInViewport(
        userMessageText(6),
      );

      // Verify message 5 is NOT visible (it should be above)
      await chatPage.chat.navigation.assertUserMessageNotInViewport(
        userMessageText(5),
      );

      // Wait for prev button to be visible
      await chatPage.chat.navigation.assertPrevButtonVisible();

      // Click prev button
      await chatPage.chat.navigation.clickPrev();

      // After clicking prev, we should have navigated to message 5
      await chatPage.chat.navigation.assertUserMessageInViewport(
        userMessageText(5),
      );
    });
  });

  test.describe("Next button", () => {
    test("should not show next button when only one user message exists", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(singleMessageChat.id);

      // Wait for message to render
      await expect(chatPage.chat.userMessages.first()).toBeVisible();

      // Wait for observer to update and verify next button is not visible
      await chatPage.chat.navigation.assertNextButtonHidden();
      await expect.soft(chatPage.chat.navigation.nextButton).not.toBeVisible();
    });

    test("should show next button when last user message is below viewport", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for loading to finish and messages to render
      await chatPage.chat.waitForLoadingComplete();
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      await chatPage.chat.navigation.releaseInitialAnchorLock();
      // Scroll to top and wait for scroll position to stabilize
      await chatPage.chat.navigation.scrollToTop();
      await chatPage.chat.navigation.assertScrollTopLessThan(50);

      // Wait for next button to appear
      await chatPage.chat.navigation.assertNextButtonVisible();
    });

    test("should not show next button when last user message is visible", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      // Scroll to bottom
      await chatPage.chat.navigation.scrollToBottom();

      // Wait for next button to disappear
      await chatPage.chat.navigation.assertNextButtonHidden();
    });

    test("should not show next button when last user message leaves viewport through top", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await expect(chatPage.chat.userMessages.first()).toBeVisible();

      // Scroll to very bottom (past all messages)
      await chatPage.chat.navigation.scrollToBottom();

      // Wait for scroll to settle and observer to update
      await chatPage.chat.navigation.assertNextButtonHidden();

      // Next button should NOT be visible (last message is above, not below)
      await expect.soft(chatPage.chat.navigation.nextButton).not.toBeVisible();
    });

    test("should navigate to next user message when clicking next", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      await chatPage.chat.navigation.releaseInitialAnchorLock();
      // Scroll to first user message and wait for scroll position to stabilize
      await chatPage.chat.navigation.scrollToTop();
      await chatPage.chat.navigation.assertScrollTopLessThan(50);

      // Wait for next button to appear
      await chatPage.chat.navigation.assertNextButtonVisible();

      // Click next button
      await chatPage.chat.navigation.clickNext();

      // After clicking next, message 2 should be visible
      await chatPage.chat.navigation.assertUserMessageInViewport(
        userMessageText(2),
      );
    });
  });

  test.describe("Bottom button", () => {
    test("should show bottom button when not at bottom of chat", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      await chatPage.chat.navigation.releaseInitialAnchorLock();
      // Scroll to top and wait for scroll position to stabilize
      await chatPage.chat.navigation.scrollToTop();
      await chatPage.chat.navigation.assertScrollTopLessThan(50);

      // Wait for bottom button to appear
      await chatPage.chat.navigation.assertBottomButtonVisible();
    });

    test("should not show bottom button when at bottom of chat", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      // Scroll to bottom
      await chatPage.chat.navigation.scrollToBottom();

      // Wait for bottom button to disappear
      await chatPage.chat.navigation.assertBottomButtonHidden();
    });

    test("should scroll to bottom when clicking bottom button", async ({
      page,
    }) => {
      const chatPage = new ChatPage(page);
      await chatPage.goto(longChat.id);

      // Wait for messages to render and loading to finish
      await chatPage.chat.waitForLoadingComplete();
      await chatPage.chat.userMessages.first().waitFor({ state: "visible" });

      // Ensure we are initially at the bottom (default behavior) or have content
      await chatPage.chat.navigation.waitForMessageInViewport(
        userMessageText(10),
      );

      // Scroll to top and wait for scroll to stabilize
      await chatPage.chat.navigation.scrollToTop();
      await chatPage.chat.navigation.assertScrollTopLessThan(50);

      // Wait for bottom button to appear
      await chatPage.chat.navigation.assertBottomButtonVisible();

      // Click bottom button
      await chatPage.chat.navigation.clickBottom();

      // Last message (9) should be visible
      await chatPage.chat.navigation.assertUserMessageInViewport(
        userMessageText(10),
      );
    });
  });
});
