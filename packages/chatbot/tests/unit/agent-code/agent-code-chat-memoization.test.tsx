/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  makeControllableSse,
  setupAgentCodeChatSeam,
  stubCssSupport,
  type ControllableSse,
} from "../../helpers/agent-code-chat-seam";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";

const renderCounts = vi.hoisted(() => new Map<string, number>());

// AgentConversation renders the real transcript, whose shells expect the app
// environment providers.
vi.mock("next/navigation", async () =>
  (await import("../../helpers/agent-code-chat-seam")).mockNextNavigation(),
);
vi.mock("@/app/providers", async () =>
  (await import("../../helpers/agent-code-chat-seam")).mockAppProviders(),
);
vi.mock("@/app/actions/theme", async () =>
  (await import("../../helpers/agent-code-chat-seam")).mockAppThemeActions(),
);

// Count each memoized AgentMessage render without replacing its behavior.
vi.mock("@/components/code/agent-message", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/code/agent-message")>();
  const React = await import("react");
  const Instrumented = React.memo(
    (props: React.ComponentProps<typeof actual.AgentMessage>) => {
      renderCounts.set(
        props.message.id,
        (renderCounts.get(props.message.id) ?? 0) + 1,
      );
      return React.createElement(actual.AgentMessage, props);
    },
    (prev, next) => {
      const prevMessage = prev.message;
      const nextMessage = next.message;
      if (
        prevMessage.id !== nextMessage.id ||
        prevMessage.role !== nextMessage.role ||
        prevMessage.content !== nextMessage.content
      ) {
        return false;
      }
      for (const key of new Set([
        ...Object.keys(prev),
        ...Object.keys(next),
      ]) as Set<keyof typeof prev>) {
        if (key === "message") continue;
        if (prev[key] !== next[key]) return false;
      }
      return true;
    },
  );
  Instrumented.displayName = "InstrumentedAgentMessage";
  return { ...actual, AgentMessage: Instrumented };
});

const seam = setupAgentCodeChatSeam();

// Direct import is safe: the component reads the mocked environment above and
// the real store/BFF seam installed by `setupAgentCodeChatSeam`.
const { AgentCodeChat } = await import("@/components/code/agent-code-chat");

const modelThinking = new Map([
  ["m", { levels: ["low"] as ("low")[], defaultLevel: "low" as const }],
]);

stubCssSupport();

beforeEach(() => {
  seam.reset();
  renderCounts.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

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

describe("AgentCodeChat composer isolation", () => {
  it("does not re-render memoized AgentMessage instances while typing multiple characters", async () => {
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "first question" },
        { id: "a1", role: "assistant", content: "first answer" },
        { id: "u2", role: "user", content: "second question" },
        { id: "a2", role: "assistant", content: "second answer" },
      ],
      cursor: null,
      running: false,
    };
    renderChat();
    await screen.findAllByTestId("edit-user-message");
    await screen.findByText("second answer");

    const initialCounts = new Map(renderCounts);
    expect(Array.from(initialCounts.keys()).sort()).toEqual([
      "a1",
      "a2",
      "u1",
      "u2",
    ]);
    for (const count of initialCounts.values()) {
      expect(count).toBeGreaterThan(0);
    }

    const textarea = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    for (const value of ["h", "he", "hel", "hell", "hello"]) {
      fireEvent.change(textarea, { target: { value } });
    }

    expect(textarea.value).toBe("hello");
    expect(Object.fromEntries(renderCounts)).toEqual(
      Object.fromEntries(initialCounts),
    );
  });

  it("does not re-render a historical response with comment threads while a newer response streams", async () => {
    let stream: ControllableSse | null = null;
    seam.snapshot = {
      messages: [
        { id: "u1", role: "user", content: "prompt" },
        { id: "a1", role: "assistant", content: "First line\nsecond line" },
      ],
      cursor: null,
      running: false,
      commentThreads: [
        {
          id: "t1",
          anchor: {
            kind: "response",
            messageId: "a1",
            startLine: 1,
            endLine: 2,
            excerpt: "First line\nsecond line",
          },
          resolved: false,
          messages: [
            {
              id: "m1",
              author: "user",
              text: "why?",
              userMessageId: "u1",
              timestamp: 1,
            },
            {
              id: "m2",
              author: "agent",
              text: "because",
              userMessageId: "u1",
              timestamp: 2,
            },
          ],
        },
      ],
    };
    seam.runResponse = () => {
      stream = makeControllableSse();
      return stream.response;
    };
    renderChat();
    await screen.findByTestId("comment-thread-cards");
    await waitFor(() =>
      expect(
        document.querySelector('[data-role="assistant"][data-message-id="a1"]'),
      ).not.toBeNull(),
    );
    const textarea = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "next question" } });
    const form = textarea.closest("form");
    if (!form) throw new Error("composer form not found");
    fireEvent.submit(form);
    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    await waitFor(() => expect(stream).not.toBeNull());
    // Wait until the running state's prop transition (composer lock) settles;
    // the historical response must then stay untouched across every chunk.
    await waitFor(() =>
      expect(screen.queryByTestId("edit-user-message")).toBeNull(),
    );
    const initialCount = renderCounts.get("a1") ?? 0;
    expect(initialCount).toBeGreaterThan(0);

    act(() => {
      stream!.push({ type: "RUN_STARTED", threadId: "s", runId: "r-next" });
      stream!.push({
        type: "TEXT_MESSAGE_CHUNK",
        messageId: "a2",
        role: "assistant",
        delta: "Streaming next answer",
      });
      stream!.push({
        type: "TEXT_MESSAGE_CHUNK",
        messageId: "a2",
        role: "assistant",
        delta: " more tokens",
      });
    });
    await waitFor(() =>
      expect(screen.getByText("Streaming next answer more tokens")).toBeDefined(),
    );
    expect(renderCounts.get("a1")).toBe(initialCount);
  });
});
