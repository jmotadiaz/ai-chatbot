/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  makeControllableSse,
  setupAgentCodeChatSeam,
  stubCssSupport,
  type ControllableSse,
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

// ChatControl renders a real <button>, but the disabled state must hold for
// either shape it can take.
const expectDisabled = (label: string) => {
  const control = screen.getByLabelText(label);
  expect(
    control instanceof HTMLButtonElement
      ? control.disabled
      : control.hasAttribute("disabled"),
  ).toBe(true);
};

describe("AgentCodeChat chip actions", () => {
  it("shows the three chip actions while a message is pending", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    renderChat();

    expect((await screen.findByTestId("followup-chip")).textContent).toContain(
      "also fix the typo",
    );
    expect(screen.getByLabelText("Edit pending follow-up")).toBeDefined();
    expect(screen.getByLabelText("Discard pending follow-up")).toBeDefined();
    expect(screen.getByLabelText("Promote to steering")).toBeDefined();
    // Exclusive dispatch: an armed follow-up is never a transcript bubble.
    expect(screen.queryByTestId("steering-pending-bubble")).toBeNull();
  });

  it("hides the chip actions when nothing is pending", async () => {
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");

    expect(screen.queryByTestId("followup-chip")).toBeNull();
    expect(screen.queryByLabelText("Edit pending follow-up")).toBeNull();
    expect(screen.queryByLabelText("Discard pending follow-up")).toBeNull();
    expect(screen.queryByLabelText("Promote to steering")).toBeNull();
  });

  it("edit returns the pending text to the textarea for rework", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    renderChat();
    await screen.findByTestId("followup-chip");
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("");

    fireEvent.click(screen.getByLabelText("Edit pending follow-up"));

    await waitFor(() => expect(seam.requests.clearQueue).toHaveLength(1));
    expect(seam.requests.clearQueue[0]).toEqual({ sessionId: "s" });
    await waitFor(() => {
      // Never auto-reenqueued: the text waits in the textarea for one more
      // explicit send, and no steering call fires.
      expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
        "also fix the typo",
      );
    });
    expect(seam.requests.steer).toHaveLength(0);
  });

  it("discard clears the queue without executing and without touching the draft", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    renderChat();
    await screen.findByTestId("followup-chip");
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "fresh idea" },
    });

    fireEvent.click(screen.getByLabelText("Discard pending follow-up"));

    await waitFor(() => expect(seam.requests.clearQueue).toHaveLength(1));
    expect(seam.requests.steer).toHaveLength(0);
    // The textarea draft is untouched: discard drops the chip, not the draft.
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe("fresh idea");
  });

  it("promote sends the pending text to steering exactly once", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    renderChat();
    await screen.findByTestId("followup-chip");

    fireEvent.click(screen.getByLabelText("Promote to steering"));

    await waitFor(() => expect(seam.requests.steer).toHaveLength(1));
    expect(seam.requests.steer[0]).toEqual({
      sessionId: "s",
      text: "also fix the typo",
    });
    expect(seam.requests.clearQueue).toHaveLength(0);
  });
});

describe("AgentCodeChat exclusive dispatch: steering as a transcript bubble", () => {
  it("shows the steering text as a bubble, no chip, and keeps the composer locked", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: ["steered text"], followUp: [] },
    };
    renderChat();

    // A promoted message is already sent: it lives in the transcript as a
    // read-only bubble, and the textarea area carries no chip at all.
    const bubble = await screen.findByTestId("steering-pending-bubble");
    expect(bubble.textContent).toContain("steered text");
    expect(screen.queryByTestId("followup-chip")).toBeNull();
    expect(screen.queryByLabelText("Edit pending follow-up")).toBeNull();
    expect(screen.queryByLabelText("Discard pending follow-up")).toBeNull();
    expect(screen.queryByLabelText("Promote to steering")).toBeNull();

    // Everything but cancel stays locked, with the bubble as the visible
    // signal of that lock.
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).disabled).toBe(true);
    expectDisabled("Queue follow-up");
    expectDisabled("Refine prompt");
  });

  it("drops the bubble with no state left once delivery empties the queue", async () => {
    let stream: ControllableSse | null = null;
    seam.snapshot = {
      messages: [],
      cursor: { epoch: "e1", seq: 1 },
      running: true,
      pending: { steering: ["steered text"], followUp: [] },
    };
    seam.connectResponse = () => {
      stream = makeControllableSse();
      return stream.response;
    };
    renderChat();

    expect((await screen.findByTestId("steering-pending-bubble")).textContent).toContain(
      "steered text",
    );
    await waitFor(() => expect(seam.requests.connect).toHaveLength(1));

    // The worker's post-delivery `queue_update` carries empty queues: no
    // "delivered" phase to transition out of, chip or bubble alike.
    act(() => {
      stream!.push({ type: "RUN_STARTED", threadId: "s", runId: "c1" });
      stream!.push({
        type: "CUSTOM",
        runId: "c1",
        name: "coding_agent_queue_update",
        value: { steering: [], followUp: [] },
      });
      stream!.close();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("steering-pending-bubble")).toBeNull();
    });
    expect(screen.queryByTestId("followup-chip")).toBeNull();
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).disabled).toBe(false);
  });
});
