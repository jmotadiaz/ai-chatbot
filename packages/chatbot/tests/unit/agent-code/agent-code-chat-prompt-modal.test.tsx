/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  waitForElementToBeRemoved,
} from "@testing-library/react";
import {
  setupAgentCodeChatSeam,
  stubCssSupport,
} from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import {
  IDLE_SESSION_CAPABILITIES,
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

const capabilities = {
  ...IDLE_SESSION_CAPABILITIES,
  prompts: [
    {
      name: "review",
      description: "Review a session",
      inputs: [
        { name: "target_session", kind: "session" as const, description: "Session", required: true },
      ],
    },
  ],
  sessions: [{ sessionId: "s1", label: "Session A" }],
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

describe("AgentCodeChat prompt modal", () => {
  it("passes the labeled sessions into the session select of the prompt form", async () => {
    renderChat();

    // The dropdown popup opens via startTransition: use async queries
    // (findBy*) instead of getBy* to wait for the flush.
    fireEvent.click(screen.getByLabelText("Select skills"));
    fireEvent.click(await screen.findByRole("tab", { name: "Prompts" }));
    fireEvent.click(await screen.findByText("review"));

    const select = (await screen.findByLabelText(/Session/)) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(Array.from(select.options).map((o) => o.textContent)).toContain(
      "Session A",
    );
  });

  it("keeps the dropdown open when the prompt modal is cancelled", async () => {
    renderChat();

    fireEvent.click(screen.getByLabelText("Select skills"));
    fireEvent.click(await screen.findByRole("tab", { name: "Prompts" }));
    fireEvent.click(await screen.findByText("review"));

    // The modal opens and the dropdown stays open behind it.
    await screen.findByLabelText(/Session/);
    expect(screen.getByRole("tab", { name: "Prompts" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // The modal unmounts synchronously on cancel; the dropdown stays open.
    expect(screen.queryByLabelText(/Session/)).toBeNull();
    expect(screen.getByRole("tab", { name: "Prompts" })).toBeTruthy();
  });

  it("closes the dropdown when the prompt is inserted", async () => {
    renderChat();

    fireEvent.click(screen.getByLabelText("Select skills"));
    fireEvent.click(await screen.findByRole("tab", { name: "Prompts" }));
    fireEvent.click(await screen.findByText("review"));

    const select = (await screen.findByLabelText(/Session/)) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "s1" } });
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));

    await waitFor(() => expect(seam.requests.promptResolve).toHaveLength(1));
    expect(seam.requests.promptResolve[0]).toEqual({
      sessionId: "s",
      body: { promptName: "review", values: { target_session: "s1" } },
    });
    await waitForElementToBeRemoved(() =>
      screen.queryByRole("tab", { name: "Prompts" }),
    );
  });
});
