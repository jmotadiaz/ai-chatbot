/** @vitest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentAnchor, CommentThread } from "coding-agent/protocol";
import {
  setupAgentCodeChatSeam,
  stubCssSupport,
} from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";

vi.mock("next/navigation", async () =>
  (await import("../../helpers/agent-code-chat-seam")).mockNextNavigation(),
);
vi.mock("@/app/providers", async () =>
  (await import("../../helpers/agent-code-chat-seam")).mockAppProviders(),
);
vi.mock("@/app/actions/theme", async () =>
  (await import("../../helpers/agent-code-chat-seam")).mockAppThemeActions(),
);

const seam = setupAgentCodeChatSeam();
stubCssSupport();

const modelThinking = new Map([
  ["m", { levels: ["low"] as "low"[], defaultLevel: "low" as const }],
]);

const responseAnchor: CommentAnchor = {
  kind: "response",
  messageId: "a1",
  startLine: 1,
  endLine: 2,
  excerpt: "First line\nsecond line",
};

function makeResponseThread(
  overrides: Partial<CommentThread> = {},
): CommentThread {
  return {
    id: "t1",
    anchor: responseAnchor,
    resolved: false,
    messages: [
      {
        id: "m1",
        author: "user",
        text: "why two states?",
        userMessageId: "u1",
        timestamp: 1,
      },
      {
        id: "m2",
        author: "agent",
        text: "**Bold** answer with `inline`",
        userMessageId: "u1",
        timestamp: 2,
      },
    ],
    ...overrides,
  };
}

const renderChat = () =>
  render(
    <CodingAgentSessionIdsProvider project="p" sessionId="s">
      <PendingCommentsProvider sessionId="s">
        <AgentCodeChat
          project="p"
          sessionId="s"
          modelId="m"
          modelThinking={modelThinking}
        />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

const cardFor = (threadId: string) =>
  document.querySelector<HTMLElement>(`[data-thread-id="${threadId}"]`)!;

const responseBlock = (messageId: string) =>
  document.querySelector<HTMLElement>(
    `[data-role="assistant"][data-message-id="${messageId}"]`,
  )!;

beforeEach(() => {
  seam.reset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("AgentConversation response comment threads", () => {
  it("opens a floating dialog thread panel from Show in response without rendering inline in the response", async () => {
    const scrollSpy = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    try {
      seam.snapshot = {
        messages: [
          { id: "u1", role: "user", content: "prompt" },
          {
            id: "a1",
            role: "assistant",
            content: "First line\nsecond line",
          },
        ],
        cursor: null,
        running: false,
        commentThreads: [makeResponseThread()],
      };
      const { container } = renderChat();
      await screen.findByTestId("comment-thread-cards");

      const card = cardFor("t1");
      fireEvent.click(
        within(card).getByRole("button", { name: "Show in response" }),
      );

      const inline = await waitFor(() =>
        document.querySelector<HTMLElement>(
          '[data-testid="comment-thread-panel"][data-thread-id="t1"]',
        ),
      );
      expect(inline).not.toBeNull();
      expect(responseBlock("a1").contains(inline)).toBe(false);
      expect(inline!.getAttribute("role")).toBe("dialog");
      expect(responseBlock("a1").getAttribute("data-highlighted")).toBe(
        "true",
      );
      expect(scrollSpy).toHaveBeenCalled();
      expect(
        container
          .querySelector('[data-comment-block="1"]')
          ?.getAttribute("data-commented"),
      ).toBe("true");
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  it("adds floating panel replies to PendingCommentsStore with threadId and response metadata", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        {
          id: "a1",
          role: "assistant",
          content: "First line\nsecond line",
        },
      ],
      cursor: null,
      running: false,
      commentThreads: [makeResponseThread()],
    };
    renderChat();
    await screen.findByTestId("comment-thread-cards");

    fireEvent.click(
      within(cardFor("t1")).getByRole("button", {
        name: "Show in response",
      }),
    );
    const inline = await waitFor(() =>
      document.querySelector<HTMLElement>(
        '[data-testid="comment-thread-panel"][data-thread-id="t1"]',
      ),
    );
    expect(inline).not.toBeNull();
    const replyBox = within(inline!).getByPlaceholderText("Reply…");
    const addButton = within(inline!).getByRole("button", {
      name: "Add to message",
    });
    fireEvent.change(replyBox, { target: { value: "looks good" } });
    fireEvent.click(addButton);

    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem("coding-agent:comments:s") ?? "[]",
      ) as Array<Record<string, unknown>>;
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        kind: "response",
        threadId: "t1",
        messageId: "a1",
        turnNumber: 1,
        startLine: 1,
        endLine: 2,
        lineText: "First line\nsecond line",
        text: "looks good",
      });
    });

    fireEvent.change(replyBox, { target: { value: "follow up reply" } });
    fireEvent.keyDown(replyBox, { key: "Enter", ctrlKey: true });
    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem("coding-agent:comments:s") ?? "[]",
      ) as Array<Record<string, unknown>>;
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        kind: "response",
        threadId: "t1",
        messageId: "a1",
        text: "follow up reply",
      });
    });
    expect(within(inline!).queryByText(/Send now|Resend/)).toBeNull();
  });

  it("closes the panel and removes the mark when resolving, and restores the mark on card reopen", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        {
          id: "a1",
          role: "assistant",
          content: "First line\nsecond line",
        },
      ],
      cursor: null,
      running: false,
      commentThreads: [makeResponseThread()],
    };
    const { container } = renderChat();

    fireEvent.click(
      await waitFor(() =>
        within(cardFor("t1")).getByRole("button", {
          name: "Show in response",
        }),
      ),
    );
    const inline = await waitFor(() =>
      document.querySelector<HTMLElement>(
        '[data-testid="comment-thread-panel"][data-thread-id="t1"]',
      ),
    );
    expect(inline).not.toBeNull();

    fireEvent.click(within(inline!).getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(seam.requests.resolveThread).toHaveLength(1));
    expect(seam.requests.resolveThread[0]).toEqual({
      sessionId: "s",
      threadId: "t1",
      body: { resolved: true },
    });

    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="comment-thread-panel"]'),
      ).toBeNull(),
    );
    await waitFor(() => {
      expect(
        container
          .querySelector('[data-comment-block="1"]')
          ?.getAttribute("data-commented"),
      ).toBeNull();
      expect(
        container.querySelector('[data-comment-marker="1"]')?.getAttribute(
          "aria-label",
        ),
      ).toContain("Add comment");
    });

    const card = cardFor("t1");
    fireEvent.click(
      within(card).getByRole("button", { name: /Toggle comment/ }),
    );
    fireEvent.click(
      await waitFor(() =>
        within(card).getByRole("button", { name: "Reopen" }),
      ),
    );
    await waitFor(() => expect(seam.requests.resolveThread).toHaveLength(2));
    expect(seam.requests.resolveThread[1]).toEqual({
      sessionId: "s",
      threadId: "t1",
      body: { resolved: false },
    });

    await waitFor(() => {
      expect(
        container
          .querySelector('[data-comment-block="1"]')
          ?.getAttribute("data-commented"),
      ).toBe("true");
      expect(
        container.querySelector('[data-comment-marker="1"]')?.getAttribute(
          "aria-label",
        ),
      ).toBe("Show comment thread on block starting at line 1");
    });
    expect(
      document.querySelector('[data-testid="comment-thread-panel"]'),
    ).toBeNull();
  });

  it("shows Replying… in the floating panel and disables Resolve/Reopen while running", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        {
          id: "a1",
          role: "assistant",
          content: "First line\nsecond line",
        },
        { id: "u2", role: "user", content: "follow up" },
      ],
      cursor: null,
      running: true,
      activeTurnThreadIds: ["t1"],
      commentThreads: [
        makeResponseThread({
          messages: [
            {
              id: "m1",
              author: "user",
              text: "active comment",
              userMessageId: "u1",
              timestamp: 1,
            },
            {
              id: "m2",
              author: "user",
              text: "active follow up",
              userMessageId: "u2",
              timestamp: 2,
            },
          ],
        }),
      ],
    };
    renderChat();

    fireEvent.click(
      await waitFor(() =>
        screen.getAllByRole("button", { name: "Show in response" })[0]!,
      ),
    );
    const inline = await waitFor(() =>
      document.querySelector<HTMLElement>(
        '[data-testid="comment-thread-panel"][data-thread-id="t1"]',
      ),
    );
    expect(inline).not.toBeNull();
    const badge = within(inline!).getByRole("status");
    expect(badge.textContent).toBe("Replying…");
    expect(
      within(inline!)
        .getByRole("button", { name: "Resolve" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("opens the floating panel instead of a CommentComposer when a marked response block is activated", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        {
          id: "a1",
          role: "assistant",
          content: "First line\nsecond line",
        },
      ],
      cursor: null,
      running: false,
      commentThreads: [makeResponseThread()],
    };
    const { container } = renderChat();
    await screen.findByTestId("comment-thread-cards");

    fireEvent.click(
      container.querySelector<HTMLElement>('[data-comment-marker="1"]')!,
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="comment-thread-panel"]'),
      ).not.toBeNull(),
    );
    expect(screen.queryByPlaceholderText("Leave a comment…")).toBeNull();
  });
});
