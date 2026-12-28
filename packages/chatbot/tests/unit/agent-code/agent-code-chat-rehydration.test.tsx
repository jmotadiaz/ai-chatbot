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

const submitForm = () => {
  const form = screen.getByTestId("chat-input").closest("form");
  if (!form) throw new Error("composer form not found");
  fireEvent.submit(form);
};

describe("AgentCodeChat mid-turn submit edge cases (ticket 04)", () => {
  it("keeps the draft and shows the banner error when the worker rejects the send", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    seam.followUpResponse = () => HttpResponse.error();
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "do not lose me" },
    });
    submitForm();

    await waitFor(() => expect(seam.requests.followUp).toHaveLength(1));
    expect(seam.requests.followUp[0]).toEqual({
      sessionId: "s",
      text: "do not lose me",
    });
    // The text survives in the textarea and the failure is visible.
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
      "do not lose me",
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/worker unreachable/i),
    );
  });

  it("clears the composer once the worker accepts the mid-turn send", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "steer a bit" },
    });
    submitForm();

    await waitFor(() => expect(seam.requests.followUp).toHaveLength(1));
    expect(seam.requests.followUp[0]).toEqual({
      sessionId: "s",
      text: "steer a bit",
    });
    await waitFor(() => {
      expect(
        (screen.getByTestId("chat-input") as HTMLTextAreaElement).value,
      ).toBe("");
    });
  });
});

describe("AgentCodeChat steering bubble after a reload (ticket 03)", () => {
  it("shows the steering rehydrated from snapshot.pending and no chip", async () => {
    // The store rehydrates `snapshot.pending` into the raw queues (ticket 01):
    // a steering-only payload lands in `steering`, and the transcript bubble is
    // rendered from there on the first paint.
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: ["steered before reload"], followUp: [] },
    };
    renderChat();

    const bubble = await screen.findByTestId("steering-pending-bubble");
    expect(bubble.textContent).toContain("steered before reload");
    expect(screen.queryByTestId("followup-chip")).toBeNull();
    // The composer stays locked to cancel while the queue drains.
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).disabled).toBe(
      true,
    );
  });

  it("shows a rehydrated follow-up as the chip and no bubble", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["queued before reload"] },
    };
    renderChat();

    expect((await screen.findByTestId("followup-chip")).textContent).toContain(
      "queued before reload",
    );
    expect(screen.queryByTestId("steering-pending-bubble")).toBeNull();
  });
});
