/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  seedPendingComments,
  setupAgentCodeChatSeam,
  stubCssSupport,
} from "../../helpers/agent-code-chat-seam";
import { AgentCodeChat } from "@/components/code/agent-code-chat";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import type { PendingComment } from "@/lib/features/code/pending-comments/types";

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

const modelThinking = new Map([
  ["m", { levels: ["low"] as ("low")[], defaultLevel: "low" as const }],
]);

const orphanedComment: PendingComment = {
  id: "rc-orphan",
  kind: "response",
  messageId: "a-missing-id",
  turnNumber: 3,
  startLine: 1,
  endLine: 1,
  lineText: "some answer",
  text: "este comentario quedó huérfano",
  createdAt: 1,
};

beforeEach(() => {
  seam.reset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("AgentCodeChat orphaned comment guard", () => {
  it("blocks submission and shows error if a response comment points to a missing message", async () => {
    seedPendingComments("s", [orphanedComment]);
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
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );
    await screen.findByLabelText("Remove comment on Response 3 line 1");

    const textarea = screen.getByTestId("chat-input");
    fireEvent.change(textarea, { target: { value: "hola agente" } });

    const submitBtn = screen.getByRole("button", { name: "Send message" });
    fireEvent.click(submitBtn);

    await waitFor(() =>
      expect(
        screen.getByText(
          "Response 3 is no longer available. Remove its orphaned comment before sending.",
        ),
      ).toBeDefined(),
    );
    expect(seam.requests.run).toHaveLength(0);
  });
});
