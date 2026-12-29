/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { openSkillsMenu } from "../../helpers/composer-menu";
import {
  setupAgentCodeChatSeam,
  stubCssSupport,
} from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import {
  IDLE_SESSION_CAPABILITIES,
  type SessionCapabilities,
} from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";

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

const seam = setupAgentCodeChatSeam();

const capabilities: SessionCapabilities = {
  ...IDLE_SESSION_CAPABILITIES,
  skills: [
    { name: "code-review", description: "Review code changes" },
    { name: "find-docs", description: "Find current documentation" },
  ],
};

stubCssSupport();

beforeEach(() => {
  seam.reset();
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
        modelThinking={new Map()}
        capabilities={capabilities}
      />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

describe("AgentCodeChat cancel", () => {
  it("cancels the running turn when the loading submit button is clicked", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");

    fireEvent.click(screen.getByLabelText("Stop"));

    await waitFor(() => expect(seam.requests.cancel).toHaveLength(1));
    expect(seam.requests.cancel[0]).toEqual({ sessionId: "s" });
  });

  it("does not cancel while the session is merely loading", async () => {
    let resolveSnapshot!: (response: Response) => void;
    seam.snapshot = () =>
      new Promise<Response>((resolve) => {
        resolveSnapshot = resolve;
      });
    renderChat();
    await waitFor(() => expect(seam.requests.snapshot).toHaveLength(1));

    fireEvent.click(screen.getByLabelText("Send message"));
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("button"),
    );
    expect(seam.requests.cancel).toHaveLength(0);

    resolveSnapshot(HttpResponse.json({ messages: [], cursor: null, running: false }));
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );
  });

  it("sends selected skills as leading commands", async () => {
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );

    await openSkillsMenu();
    fireEvent.click(await screen.findByText("code-review"));
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "Review this change" },
    });
    fireEvent.click(screen.getByLabelText("Send message"));

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    const body = seam.requests.run[0]!;
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.at(-1)).toMatchObject({
      role: "user",
      content: "/skill:code-review\n\nReview this change",
    });
    // No Message Edit in flight: the branch field travels empty.
    expect(body.forwardedProps).toEqual({});
  });
});
