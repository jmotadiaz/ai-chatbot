/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  setupAgentCodeChatSeam,
  stubCssSupport,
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
});
