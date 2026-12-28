/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import {
  seedPendingComments,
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

stubCssSupport();

const capabilities: SessionCapabilities = {
  ...IDLE_SESSION_CAPABILITIES,
  level: "low",
  setLevel: () => {},
};

const modelThinking = new Map([
  ["m", { levels: ["low", "high"] as ("low" | "high")[], defaultLevel: "low" as const }],
]);

const fileComment = {
  id: "c1",
  file: "src/a.ts",
  startLine: 3,
  endLine: 3,
  lineText: "const x = 1;",
  text: "fix this",
  createdAt: 1,
};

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
        modelThinking={modelThinking}
        capabilities={capabilities}
      />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

const isDisabled = (el: Element | null) =>
  el instanceof HTMLButtonElement ||
  el instanceof HTMLTextAreaElement ||
  el instanceof HTMLInputElement
    ? el.disabled
    : el?.hasAttribute("disabled") ?? false;

const expectDisabled = (el: Element | null) => {
  expect(isDisabled(el)).toBe(true);
};
const expectEnabled = (el: Element | null) => {
  expect(isDisabled(el)).toBe(false);
};

describe("AgentCodeChat composer guards (ticket 03)", () => {
  it("locks turn-scoped controls while a turn runs, without chip", async () => {
    seedPendingComments("s", [fileComment]);
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    await screen.findByLabelText("Remove comment on src/a.ts line 3");

    // Turn config and non-text sources do not apply until the next turn.
    expectDisabled(screen.getByLabelText("Attach files"));
    expectDisabled(screen.getByLabelText("Select skills"));
    expectDisabled(screen.getByLabelText(/Reasoning effort/));
    expectDisabled(
      screen.getByLabelText("Remove comment on src/a.ts line 3"),
    );
    // Composing plain text for the follow-up stays possible.
    expectEnabled(screen.getByTestId("chat-input"));
    // Empty draft: nothing to queue yet. With text, the follow-up path
    // stays open while the turn runs.
    expectDisabled(screen.getByLabelText("Queue follow-up"));
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "steer a bit" },
    });
    expectEnabled(screen.getByLabelText("Queue follow-up"));
  });

  it("leaves every scope enabled while idle", async () => {
    seedPendingComments("s", [fileComment]);
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );
    await screen.findByLabelText("Remove comment on src/a.ts line 3");

    expectEnabled(screen.getByLabelText("Attach files"));
    expectEnabled(screen.getByLabelText("Select skills"));
    expectEnabled(screen.getByLabelText(/Reasoning effort/));
    expectEnabled(
      screen.getByLabelText("Remove comment on src/a.ts line 3"),
    );
    expectEnabled(screen.getByTestId("chat-input"));
  });

  it("with a pending chip only chip-plus-cancel stay alive", async () => {
    seedPendingComments("s", [fileComment]);
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    renderChat();
    await screen.findByTestId("followup-chip");
    await screen.findByLabelText("Remove comment on src/a.ts line 3");

    // The chip itself survives (ticket 02 owns its actions).
    expect(screen.getByTestId("followup-chip")).toBeDefined();
    // Everything else locks: textarea, follow-up and the idle send path.
    expectDisabled(screen.getByTestId("chat-input"));
    expectDisabled(screen.getByLabelText("Queue follow-up"));
    expectDisabled(screen.getByLabelText("Attach files"));
    expectDisabled(screen.getByLabelText("Select skills"));
    expectDisabled(screen.getByLabelText(/Reasoning effort/));
    // Cancel stays alive: in loading mode ChatControl ignores `disabled`,
    // so the spinner keeps its abort handler.
    const cancel = screen.getByLabelText("Send message");
    expect(cancel).toBeDefined();
    expect(cancel.getAttribute("disabled")).toBeNull();
  });

  it("idle send opens a new turn through sendMessage, never the queue", async () => {
    renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "start fresh work" },
    });
    fireEvent.click(screen.getByLabelText("Send message"));

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    expect(seam.requests.followUp).toHaveLength(0);
  });

  it("aborting with a pending chip returns its text to the textarea as a draft", async () => {
    seam.snapshot = {
      messages: [],
      cursor: null,
      running: true,
      pending: { steering: [], followUp: ["also fix the typo"] },
    };
    seam.cancelResponse = () =>
      HttpResponse.json({
        cancelled: true,
        cleared: { steering: [], followUp: ["also fix the typo"] },
      });
    renderChat();
    await screen.findByTestId("followup-chip");

    fireEvent.click(screen.getByLabelText("Send message"));

    await waitFor(() => expect(seam.requests.cancel).toHaveLength(1));
    await waitFor(() => {
      expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
        "also fix the typo",
      );
    });
  });
});
