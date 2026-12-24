/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { setupAgentCodeChatSeam } from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { FileBrowserProvider } from "@/components/code/file-browser/file-browser-provider";

// AgentConversation renders the real transcript, whose shells expect the app
// environment providers.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/providers", () => ({
  useSidebarContext: () => ({
    showSidebar: false,
    setShowSidebar: () => {},
    toggleSidebar: () => {},
  }),
}));
vi.mock("@/app/actions/theme", () => ({ updateTheme: vi.fn() }));

const seam = setupAgentCodeChatSeam();

// jsdom in this setup does not expose the CSS global the Textarea autosize
// effect probes.
vi.stubGlobal("CSS", { supports: () => true });

beforeEach(() => {
  seam.reset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

const renderChat = () =>
  render(
    <FileBrowserProvider project="p" sessionId="s">
      <AgentCodeChat project="p" sessionId="s" modelId="m" modelThinking={new Map()} />
    </FileBrowserProvider>,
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
