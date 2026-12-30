/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { openSkillsMenu } from "../../helpers/composer-menu";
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
  skills: [{ name: "review", description: "Review code changes" }],
};

const modelThinking = new Map([
  ["m", { levels: ["low"] as ("low")[], defaultLevel: "low" as const }],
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

const submitForm = () => {
  const form = screen.getByTestId("chat-input").closest("form");
  if (!form) throw new Error("composer form not found");
  fireEvent.submit(form);
};

// Arms a Skill while the initial snapshot is still loading (the controls only
// lock once the session reports running), then resolves a running snapshot so
// the armed selection survives into an active turn.
async function renderRunningWithArmedSkill() {
  let resolveSnapshot!: (response: Response) => void;
  seam.snapshot = () =>
    new Promise<Response>((resolve) => {
      resolveSnapshot = resolve;
    });
  renderChat();

  await openSkillsMenu();
  fireEvent.click(await screen.findByText("review"));
  expect(screen.getByLabelText("Selected skills").textContent).toContain("review");

  resolveSnapshot(HttpResponse.json({ messages: [], cursor: null, running: true }));
  await screen.findByLabelText("Queue follow-up");
}

describe("AgentCodeChat mid-turn submit validation (US8)", () => {
  it("blocks a mid-turn submit with an armed skill: precise error, draft preserved, worker untouched", async () => {
    await renderRunningWithArmedSkill();
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "steer a bit" },
    });
    submitForm();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(
        /skills cannot be queued.*plain text only/i,
      );
    });
    expect(seam.requests.run).toHaveLength(0);
    expect(seam.requests.followUp).toHaveLength(0);
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
      "steer a bit",
    );
  });

  it("blocks a mid-turn submit with pending file comments: precise error, draft preserved", async () => {
    seedPendingComments("s", [fileComment]);
    seam.snapshot = { messages: [], cursor: null, running: true };
    renderChat();
    await screen.findByLabelText("Queue follow-up");
    await screen.findByLabelText("Remove comment on src/a.ts line 3");
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "steer a bit" },
    });
    submitForm();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(
        /comments cannot be queued while a turn is running.*wait for the turn/i,
      );
    });
    expect(seam.requests.run).toHaveLength(0);
    expect(seam.requests.followUp).toHaveLength(0);
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
      "steer a bit",
    );
  });

  it("blocks the follow-up button with an armed skill instead of silently enqueueing the bare text", async () => {
    await renderRunningWithArmedSkill();
    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "steer a bit" },
    });
    fireEvent.click(screen.getByLabelText("Queue follow-up"));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(
        /skills cannot be queued.*plain text only/i,
      );
    });
    expect(seam.requests.followUp).toHaveLength(0);
    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).value).toBe(
      "steer a bit",
    );
  });
});
