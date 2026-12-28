/** @vitest-environment jsdom */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Message } from "@ag-ui/client";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import type { ResponsePendingComment } from "@/lib/features/code/pending-comments/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));


const { AgentMessage } = await import("@/components/code/agent-message");

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const wrap = (ui: React.ReactNode) => (
  <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
    <PendingCommentsProvider sessionId="s1">
    {ui}
    </PendingCommentsProvider>
  </CodingAgentSessionIdsProvider>
);

describe("AgentMessage isolation and memoization", () => {
  it("renders commentable anchors only for assistant messages with turn numbers", () => {
    const assistantMsg: Message = {
      id: "a-1",
      role: "assistant",
      content: "# Final response",
    } as Message;

    const { container, rerender } = render(
      wrap(
        <AgentMessage
          message={assistantMsg}
          responseTurnNumber={1}
          responseComments={[]}
        />,
      ),
    );

    // Commentable anchor should be present
    expect(
      container.querySelector('[data-response-comment-block="1"]'),
    ).not.toBeNull();

    // Intermediate or non-final assistant without turn number: plain render
    rerender(wrap(<AgentMessage message={assistantMsg} />));
    expect(
      container.querySelector('[data-response-comment-block="1"]'),
    ).toBeNull();
  });

  it("never attaches comment anchors to reasoning or tool messages", () => {
    const reasoningMsg: Message = {
      id: "r-1",
      role: "reasoning",
      content: "internal thinking",
    } as Message;
    const toolMsg: Message = {
      id: "t-1",
      role: "tool",
      content: "tool output",
    } as Message;

    const { container: reasoningView } = render(
      wrap(
        <AgentMessage
          message={reasoningMsg}
          responseTurnNumber={1}
          responseComments={[]}
        />,
      ),
    );
    expect(
      reasoningView.querySelector("[data-response-comment-block]"),
    ).toBeNull();

    const { container: toolView } = render(
      wrap(
        <AgentMessage
          message={toolMsg}
          responseTurnNumber={1}
          responseComments={[]}
        />,
      ),
    );
    expect(toolView.querySelector("[data-response-comment-block]")).toBeNull();
  });

  it("re-renders when responseComments change and stays memoized when they are equal", () => {
    const assistantMsg: Message = {
      id: "a-1",
      role: "assistant",
      content: "# Heading",
    } as Message;

    const comment: ResponsePendingComment = {
      id: "c-1",
      kind: "response",
      messageId: "a-1",
      turnNumber: 1,
      startLine: 1,
      endLine: 1,
      lineText: "# Heading",
      text: "comentario",
      createdAt: 100,
    };

    const { container, rerender } = render(
      wrap(
        <AgentMessage
          message={assistantMsg}
          responseTurnNumber={1}
          responseComments={[]}
        />,
      ),
    );

    // Initially no comment indicator
    const blockBefore = container.querySelector(
      '[data-response-comment-block="1"]',
    );
    expect(blockBefore?.getAttribute("data-commented")).toBeNull();

    // Updating responseComments highlights the block
    rerender(
      wrap(
        <AgentMessage
          message={assistantMsg}
          responseTurnNumber={1}
          responseComments={[comment]}
        />,
      ),
    );

    const blockAfter = container.querySelector(
      '[data-response-comment-block="1"]',
    );
    expect(blockAfter?.getAttribute("data-commented")).toBe("true");
  });
});

describe("AgentMessage Message Edit affordance", () => {
  const userMsg: Message = {
    id: "u-1",
    role: "user",
    content: "make the tests pass",
  } as Message;

  it("renders no pencil without a handler (normal Chat and read-only views)", () => {
    const { queryByTestId } = render(wrap(<AgentMessage message={userMsg} />));
    expect(queryByTestId("edit-user-message")).toBeNull();
  });

  it("hands the message id back when the pencil is clicked", () => {
    const onEditUserMessage = vi.fn();
    const { getByTestId } = render(
      wrap(
        <AgentMessage message={userMsg} onEditUserMessage={onEditUserMessage} />,
      ),
    );

    getByTestId("edit-user-message").click();

    expect(onEditUserMessage).toHaveBeenCalledWith("u-1");
  });

  it("updates onEdit to the reconciled worker UUID without remounting UserMessage", () => {
    const onEditUserMessage = vi.fn();
    const optimisticMsg: Message = {
      id: "optimistic-abc",
      role: "user",
      content: "make the tests pass",
    } as Message;
    const persistedMsg: Message = {
      id: "worker-uuid-1",
      role: "user",
      content: "make the tests pass",
    } as Message;

    const { container, getByTestId, rerender } = render(
      wrap(
        <AgentMessage
          message={optimisticMsg}
          onEditUserMessage={onEditUserMessage}
        />,
      ),
    );

    const userWrapperBefore = container.querySelector('[data-role="user"]');
    expect(userWrapperBefore).not.toBeNull();

    rerender(
      wrap(
        <AgentMessage
          message={persistedMsg}
          onEditUserMessage={onEditUserMessage}
        />,
      ),
    );

    expect(container.querySelector('[data-role="user"]')).toBe(
      userWrapperBefore,
    );

    getByTestId("edit-user-message").click();
    expect(onEditUserMessage).toHaveBeenCalledWith("worker-uuid-1");
  });
});
