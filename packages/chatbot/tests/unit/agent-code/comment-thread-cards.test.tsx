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

const fileAnchor = (path = "src/a.ts", line = 87): CommentAnchor => ({
  kind: "file",
  path,
  startLine: line,
  endLine: line,
  excerpt: `const x = ${line};`,
});

function makeThread(overrides: Partial<CommentThread> = {}): CommentThread {
  return {
    id: "t1",
    anchor: fileAnchor(),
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

const openCard = (card: HTMLElement) => {
  const toggle = card.querySelector("button[aria-expanded]");
  if (toggle?.getAttribute("aria-expanded") === "false") {
    fireEvent.click(toggle);
  }
};

beforeEach(() => {
  seam.reset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("Comment Thread cards under user messages", () => {
  it("collapses all cards by default with summary and opens them on click or Show", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "first" },
        { id: "a1", role: "assistant", content: "one" },
        { id: "u2", role: "user", content: "" },
        { id: "a2", role: "assistant", content: "two" },
      ],
      cursor: null,
      running: false,
      commentThreads: [
        makeThread({
          id: "t1",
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
            {
              id: "m3",
              author: "user",
              text: "follow up",
              userMessageId: "u2",
              timestamp: 3,
            },
            {
              id: "m4",
              author: "agent",
              text: "follow up answer",
              userMessageId: "u2",
              timestamp: 4,
            },
          ],
        }),
        makeThread({
          id: "t2",
          anchor: fileAnchor("src/b.ts", 10),
          messages: [
            {
              id: "n1",
              author: "user",
              text: "another comment",
              userMessageId: "u2",
              timestamp: 5,
            },
            {
              id: "n2",
              author: "agent",
              text: "```ts\nconst n = 1;\n```",
              userMessageId: "u2",
              timestamp: 6,
            },
          ],
        }),
      ],
    };
    renderChat();

    await waitFor(() =>
      expect(screen.getAllByTestId("comment-thread-cards")).toHaveLength(2),
    );
    const panels = screen.getAllByTestId("comment-thread-cards");
    const u1Panel = panels[0]!;
    const u2Panel = panels[1]!;
    expect(u1Panel.getAttribute("data-user-message-id")).toBe("u1");
    expect(u2Panel.getAttribute("data-user-message-id")).toBe("u2");

    // All cards — including those of the latest comment message — start closed.
    const olderCard = within(u1Panel).getByTestId("comment-thread-card");
    const olderToggle = olderCard.querySelector("button[aria-expanded]")!;
    expect(olderToggle.getAttribute("aria-expanded")).toBe("false");
    expect(olderCard.textContent).toContain("Bold");
    expect(olderCard.textContent).toContain("Continues in a later message");

    const u2Cards = within(u2Panel).getAllByTestId("comment-thread-card");
    expect(u2Cards).toHaveLength(2);
    const latestT1 = u2Cards.find(
      (card) => card.getAttribute("data-thread-id") === "t1",
    )!;
    expect(
      latestT1.querySelector("button[aria-expanded]")?.getAttribute(
        "aria-expanded",
      ),
    ).toBe("false");
    const t2Card = u2Cards.find(
      (card) => card.getAttribute("data-thread-id") === "t2",
    )!;
    expect(
      t2Card.querySelector("button[aria-expanded]")?.getAttribute(
        "aria-expanded",
      ),
    ).toBe("false");

    // Closed cards render summary and status badge, not reply boxes.
    expect(within(latestT1).queryByPlaceholderText("Reply…")).toBeNull();
    expect(within(t2Card).queryByPlaceholderText("Reply…")).toBeNull();
    expect(within(olderCard).queryByPlaceholderText("Reply…")).toBeNull();

    // Opening the latest card reveals its reply box; opening t2 reveals its Markdown.
    openCard(latestT1);
    expect(within(latestT1).getByPlaceholderText("Reply…")).toBeDefined();
    expect(within(olderCard).queryByPlaceholderText("Reply…")).toBeNull();

    openCard(t2Card);
    await waitFor(() => {
      expect(
        t2Card.querySelector('[data-streamdown="code-block"]'),
      ).not.toBeNull();
    });

    // Older cards open on click with Markdown and no direct-send actions, and
    // only the latest card for a thread offers the reply box.
    openCard(olderCard);
    expect(olderToggle.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => {
      const strong = olderCard.querySelector('[data-streamdown="strong"]');
      expect(strong?.textContent).toBe("Bold");
      const inlineCode = olderCard.querySelector(
        '[data-streamdown="inline-code"]',
      );
      expect(inlineCode?.textContent).toBe("inline");
    });
    expect(within(olderCard).queryByPlaceholderText("Reply…")).toBeNull();
    expect(within(olderCard).queryByText(/Send now|Resend/)).toBeNull();

    // Clicking toggle closes it again.
    fireEvent.click(olderToggle);
    expect(olderToggle.getAttribute("aria-expanded")).toBe("false");

    // Show from an older card expands and targets the latest card.
    fireEvent.click(within(u1Panel).getByRole("button", { name: "Show" }));
    expect(
      latestT1.querySelector("button[aria-expanded]")?.getAttribute(
        "aria-expanded",
      ),
    ).toBe("true");
  });

  it("shows Replying… with role=status, No reply and Resolved badges, and disables Resolve/Reopen while running", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        { id: "a1", role: "assistant", content: "answer" },
      ],
      cursor: null,
      running: true,
      activeTurnThreadIds: ["t-replying"],
      commentThreads: [
        makeThread({
          id: "t-replying",
          messages: [
            {
              id: "r1",
              author: "user",
              text: "active comment",
              userMessageId: "u1",
              timestamp: 1,
            },
          ],
        }),
        makeThread({
          id: "t-noreply",
          anchor: fileAnchor("src/b.ts", 1),
          messages: [
            {
              id: "n1",
              author: "user",
              text: "unanswered comment",
              userMessageId: "u1",
              timestamp: 2,
            },
          ],
        }),
        makeThread({
          id: "t-resolved",
          anchor: fileAnchor("src/c.ts", 2),
          resolved: true,
          messages: [
            {
              id: "d1",
              author: "user",
              text: "resolved comment",
              userMessageId: "u1",
              timestamp: 3,
            },
            {
              id: "d2",
              author: "agent",
              text: "done",
              userMessageId: "u1",
              timestamp: 4,
            },
          ],
        }),
      ],
    };
    renderChat();
    await screen.findByTestId("comment-thread-cards");

    // Status badges are visible without expanding cards.
    const replying = screen.getByText("Replying…");
    expect(replying.getAttribute("role")).toBe("status");
    expect(screen.getByText("No reply")).toBeDefined();
    expect(screen.getByText("Resolved")).toBeDefined();

    const resolvedCard = cardFor("t-resolved");
    openCard(resolvedCard);
    expect(
      within(resolvedCard).getByRole("button", { name: "Reopen" }).hasAttribute(
        "disabled",
      ),
    ).toBe(true);
    expect(within(resolvedCard).getByPlaceholderText("Reply to reopen…")).toBeDefined();

    const noReplyCard = cardFor("t-noreply");
    openCard(noReplyCard);
    expect(
      within(noReplyCard).getByRole("button", { name: "Resolve" }).hasAttribute(
        "disabled",
      ),
    ).toBe(true);
  });

  it("calls the resolve route for Resolve/Reopen and adds replies to pending comments", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        { id: "a1", role: "assistant", content: "answer" },
      ],
      cursor: null,
      running: false,
      commentThreads: [makeThread()],
    };
    renderChat();
    await screen.findByTestId("comment-thread-cards");

    const card = cardFor("t1");
    openCard(card);
    fireEvent.click(within(card).getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(seam.requests.resolveThread).toHaveLength(1));
    expect(seam.requests.resolveThread[0]).toEqual({
      sessionId: "s",
      threadId: "t1",
      body: { resolved: true },
    });
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: "Reopen" })).toBeDefined(),
    );

    fireEvent.click(within(card).getByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(seam.requests.resolveThread).toHaveLength(2));
    expect(seam.requests.resolveThread[1]?.body).toEqual({ resolved: false });
    await waitFor(() =>
      expect(within(card).getByRole("button", { name: "Resolve" })).toBeDefined(),
    );

    const replyBox = within(card).getByPlaceholderText("Reply…");
    const addButton = within(card).getByRole("button", {
      name: "Add to message",
    });
    expect(addButton.hasAttribute("disabled")).toBe(true);
    fireEvent.change(replyBox, { target: { value: "looks good" } });
    expect(addButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(addButton);

    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem("coding-agent:comments:s") ?? "[]",
      ) as Array<Record<string, unknown>>;
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        threadId: "t1",
        file: "src/a.ts",
        text: "looks good",
      });
    });

    // Cmd/Ctrl+Enter also saves to pending (and updates the same thread draft).
    fireEvent.change(replyBox, { target: { value: "follow up reply" } });
    fireEvent.keyDown(replyBox, { key: "Enter", ctrlKey: true });
    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem("coding-agent:comments:s") ?? "[]",
      ) as Array<Record<string, unknown>>;
      expect(stored[0]).toMatchObject({
        threadId: "t1",
        text: "follow up reply",
      });
    });
  });

  it("offers Open file and Show in response actions", async () => {
    const scrollSpy = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    try {
      seam.snapshot = {
        messages: [
          { id: "u1", role: "user", content: "prompt" },
          { id: "a1", role: "assistant", content: "answer" },
        ],
        cursor: null,
        running: false,
        commentThreads: [
          makeThread({ id: "t-file" }),
          makeThread({
            id: "t-response",
            anchor: {
              kind: "response",
              messageId: "a1",
              startLine: 1,
              endLine: 1,
              excerpt: "answer",
            },
          }),
        ],
      };
      const { container } = renderChat();
      await screen.findByTestId("comment-thread-cards");

      const fileCard = cardFor("t-file");
      const link = within(fileCard).getByRole("link", { name: "Open file" });
      expect(link.getAttribute("href")).toBe(
        "/agent/code/p/s/files?scope=tree&file=src%2Fa.ts&line=87",
      );

      const responseCard = cardFor("t-response");
      fireEvent.click(
        within(responseCard).getByRole("button", {
          name: "Show in response",
        }),
      );
      const assistant = container.querySelector('[data-role="assistant"]');
      expect(assistant?.getAttribute("data-message-id")).toBe("a1");
      expect(assistant?.getAttribute("data-highlighted")).toBe("true");
      expect(scrollSpy).toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });
});
