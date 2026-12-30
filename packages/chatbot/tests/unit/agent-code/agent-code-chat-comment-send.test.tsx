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
import { HttpResponse } from "msw";
import type { CommentThread } from "coding-agent/protocol";
import {
  makeSseResponse,
  seedPendingComments,
  setupAgentCodeChatSeam,
  stubCssSupport,
} from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import type { PendingComment } from "@/lib/features/code/pending-comments/types";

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

const fileComment: PendingComment = {
  id: "c1",
  file: "src/a.ts",
  startLine: 3,
  endLine: 3,
  lineText: "const x = 1;",
  text: "fix this",
  createdAt: 1,
};

const responseComment: PendingComment = {
  id: "c2",
  kind: "response",
  messageId: "a1",
  turnNumber: 1,
  startLine: 2,
  endLine: 2,
  lineText: "const y = 2;",
  text: "why?",
  createdAt: 2,
};

function commentThread(overrides: Partial<CommentThread> = {}): CommentThread {
  return {
    id: "t1",
    anchor: {
      kind: "file",
      path: "src/a.ts",
      startLine: 87,
      endLine: 87,
      excerpt: "const x = 1;",
    },
    resolved: false,
    messages: [
      {
        id: "tm1",
        author: "user",
        text: "why two states?",
        userMessageId: "u1",
        timestamp: 1,
      },
    ],
    ...overrides,
  };
}

const renderChat = (onFirstPrompt?: (label: string) => void) =>
  render(
    <CodingAgentSessionIdsProvider project="p" sessionId="s">
      <PendingCommentsProvider sessionId="s">
        <AgentCodeChat
          project="p"
          sessionId="s"
          modelId="m"
          modelThinking={modelThinking}
          onFirstPrompt={onFirstPrompt}
        />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

const textarea = () => screen.getByTestId("chat-input") as HTMLTextAreaElement;
const submitForm = () => {
  const form = textarea().closest("form");
  if (!form) throw new Error("composer form not found");
  fireEvent.submit(form);
};

beforeEach(() => {
  seam.reset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("AgentCodeChat structured comment sending", () => {
  it("sends structured comments in forwardedProps instead of flattening them in the prompt", async () => {
    seam.snapshot = {
      messages: [
        { id: "u0", role: "user", content: "previous" },
        { id: "a1", role: "assistant", content: "previous answer" },
      ],
      cursor: null,
      running: false,
    };
    seedPendingComments("s", [fileComment, responseComment]);
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe(
        "submit",
      ),
    );

    fireEvent.change(textarea(), { target: { value: "look at these" } });
    submitForm();

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    const body = seam.requests.run[0]!;
    expect(body.forwardedProps).toEqual({
      comments: [
        {
          anchor: {
            kind: "file",
            path: "src/a.ts",
            startLine: 3,
            endLine: 3,
            excerpt: "const x = 1;",
          },
          text: "fix this",
        },
        {
          anchor: {
            kind: "response",
            messageId: "a1",
            startLine: 2,
            endLine: 2,
            excerpt: "const y = 2;",
          },
          text: "why?",
        },
      ],
    });
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.at(-1)).toMatchObject({
      role: "user",
      content: "look at these",
    });
    expect(JSON.stringify(messages)).not.toContain("Code review comments");
  });

  it("allows sending with an empty prompt when pending comments exist", async () => {
    seedPendingComments("s", [fileComment]);
    renderChat();
    const send = await waitFor(() => {
      const button = screen.getByLabelText("Send message");
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    });

    fireEvent.click(send);

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    const body = seam.requests.run[0]!;
    expect(body.forwardedProps).toEqual({
      comments: [
        {
          anchor: {
            kind: "file",
            path: "src/a.ts",
            startLine: 3,
            endLine: 3,
            excerpt: "const x = 1;",
          },
          text: "fix this",
        },
      ],
    });
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.at(-1)).toMatchObject({ role: "user", content: "" });
    await waitFor(() =>
      expect(screen.queryByTestId("pending-comments-bar")).toBeNull(),
    );
  });

  it("merges rejected comments back into PendingCommentsStore on a pre-RUN_STARTED rejection", async () => {
    seam.runResponse = () =>
      HttpResponse.json({ error: "bad comments" }, { status: 400 });
    seedPendingComments("s", [fileComment]);
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe(
        "submit",
      ),
    );

    fireEvent.change(textarea(), { target: { value: "hello" } });
    submitForm();

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getByTestId("pending-comments-bar")).toBeDefined();
      expect(
        screen.getByLabelText("Remove comment on src/a.ts line 3"),
      ).toBeDefined();
    });
    expect(
      JSON.parse(
        window.localStorage.getItem("coding-agent:comments:s") ?? "[]",
      ),
    ).toHaveLength(1);
  });

  it("does not restore comments when the run fails after RUN_STARTED", async () => {
    seam.runResponse = () =>
      makeSseResponse([
        { type: "RUN_STARTED", threadId: "s", runId: "r" },
        {
          type: "RUN_ERROR",
          threadId: "s",
          runId: "r",
          message: "stream cut",
        },
      ]);
    seedPendingComments("s", [fileComment]);
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe(
        "submit",
      ),
    );

    fireEvent.change(textarea(), { target: { value: "hello" } });
    submitForm();

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/stream cut/),
    );
    expect(screen.queryByTestId("pending-comments-bar")).toBeNull();
    expect(window.localStorage.getItem("coding-agent:comments:s")).toBeNull();
  });
});

describe("AgentCodeChat prompt-less sends and session label", () => {
  it("renders a compact header with Edit and a navigation anchor for a prompt-less comment send", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "" },
        { id: "a1", role: "assistant", content: "answer" },
      ],
      cursor: null,
      running: false,
      commentThreads: [
        commentThread({ id: "t1" }),
        commentThread({
          id: "t2",
          messages: [
            {
              id: "tm2",
              author: "user",
              text: "second comment",
              userMessageId: "u1",
              timestamp: 2,
            },
          ],
        }),
      ],
    };
    const { container } = renderChat();
    const header = await screen.findByTestId("user-comment-compact-header");
    expect(header.textContent).toContain("2 comments");
    const userWrapper = container.querySelector('[data-role="user"]');
    expect(userWrapper).not.toBeNull();
    expect(userWrapper?.contains(header)).toBe(true);
    expect(screen.getByTestId("chat-navigation-wrapper")).toBeDefined();

    fireEvent.click(screen.getByTestId("edit-user-message"));
    expect(screen.getByTestId("edit-message-banner")).toBeDefined();
  });

  it("derives the session label from the first comment when the first prompt text is empty", async () => {
    const onFirstPrompt = vi.fn();
    seam.snapshot = {
      messages: [{ id: "u1", role: "user", content: "" }],
      cursor: null,
      running: false,
      commentThreads: [
        commentThread({
          messages: [
            {
              id: "tm1",
              author: "user",
              text: "why two states?",
              userMessageId: "u1",
              timestamp: 1,
            },
          ],
        }),
      ],
    };
    renderChat(onFirstPrompt);

    await waitFor(() =>
      expect(onFirstPrompt).toHaveBeenCalledWith("why two states?"),
    );
  });
});

describe("AgentCodeChat pending comments during a running turn", () => {
  it("keeps pending comment chips editable and removable while isRunning", async () => {
    seedPendingComments("s", [fileComment]);
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    const remove = await screen.findByLabelText(
      "Remove comment on src/a.ts line 3",
    );
    expect(remove.hasAttribute("disabled")).toBe(false);

    fireEvent.click(remove);
    await waitFor(() =>
      expect(screen.queryByTestId("pending-comments-bar")).toBeNull(),
    );
  });
});

describe("AgentCodeChat Message Edit with comments", () => {
  it("warns that the edited message's threads are not restored and leaves PendingCommentsStore untouched", async () => {
    seedPendingComments("s", [fileComment]);
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "first prompt" },
        { id: "a1", role: "assistant", content: "answer" },
      ],
      cursor: null,
      running: false,
      commentThreads: [commentThread()],
    };
    renderChat();
    await screen.findByTestId("edit-user-message");
    await screen.findByTestId("pending-comments-bar");
    const storedBefore = window.localStorage.getItem(
      "coding-agent:comments:s",
    );

    fireEvent.click(screen.getByTestId("edit-user-message"));

    const banner = screen.getByTestId("edit-message-banner");
    expect(banner.textContent).toContain(
      "This message's comment threads are not restored in the composer and will be discarded if you send this edit.",
    );
    expect(screen.getByTestId("pending-comments-bar")).toBeDefined();
    expect(
      within(screen.getByTestId("pending-comments-bar")).getByText("fix this"),
    ).toBeDefined();
    expect(window.localStorage.getItem("coding-agent:comments:s")).toBe(
      storedBefore,
    );

    fireEvent.click(screen.getByLabelText("Cancel edit"));

    expect(screen.queryByTestId("edit-message-banner")).toBeNull();
    expect(screen.getByTestId("pending-comments-bar")).toBeDefined();
    expect(window.localStorage.getItem("coding-agent:comments:s")).toBe(
      storedBefore,
    );
  });
});
