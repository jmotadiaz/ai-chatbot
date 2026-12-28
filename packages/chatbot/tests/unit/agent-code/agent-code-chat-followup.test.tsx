/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import {
  setupAgentCodeChatSeam,
  stubCssSupport,
} from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";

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
      <AgentCodeChat project="p" sessionId="s" modelId="m" modelThinking={new Map()} />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

describe("AgentCodeChat follow-up", () => {
  it("hides the follow-up button while no turn is running", async () => {
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );
    expect(screen.queryByLabelText("Queue follow-up")).toBeNull();
  });

  it("shows the follow-up button during an active turn", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    expect(await screen.findByLabelText("Queue follow-up")).toBeDefined();
  });

  it("enqueues the typed text and clears the textarea on success", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "also fix the typo" },
    });
    fireEvent.click(screen.getByLabelText("Queue follow-up"));

    await waitFor(() => expect(seam.requests.followUp).toHaveLength(1));
    expect(seam.requests.followUp[0]).toEqual({
      sessionId: "s",
      text: "also fix the typo",
    });
    await waitFor(() => {
      // No jest-dom in this repo; read the native property.
      expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("");
    });
  });

  it("keeps the typed text when enqueueing fails", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    seam.followUpResponse = () => HttpResponse.error();
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "also fix the typo" },
    });
    fireEvent.click(screen.getByLabelText("Queue follow-up"));

    await waitFor(() => expect(seam.requests.followUp).toHaveLength(1));
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
      "also fix the typo",
    );
  });

  it("shows the pending chip above the textarea", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    renderChat();
    const chip = await screen.findByTestId("followup-chip");
    expect(chip.textContent).toContain("also fix the typo");
  });

  it("hides the chip when nothing is pending", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    expect(screen.queryByTestId("followup-chip")).toBeNull();
  });
});
