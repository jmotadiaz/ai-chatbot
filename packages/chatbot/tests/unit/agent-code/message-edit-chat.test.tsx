/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import {
  makeControllableSse,
  setupAgentCodeChatSeam,
  stubCssSupport,
  type ControllableSse,
} from "../../helpers/agent-code-chat-seam";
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

// Direct import is safe: the component reads the mocked environment above and
// the real store/BFF seam installed by `setupAgentCodeChatSeam`.
const { AgentCodeChat } = await import("@/components/code/agent-code-chat");

const USER_MESSAGE = {
  id: "u1",
  role: "user" as const,
  content: "/skill:archify original question",
};
const ASSISTANT_MESSAGE = { id: "a1", role: "assistant" as const, content: "answer" };

const modelThinking = new Map([
  ["m", { levels: ["low"] as ("low")[], defaultLevel: "low" as const }],
]);

stubCssSupport();

beforeEach(() => {
  seam.reset();
  seam.snapshot = {
    messages: [USER_MESSAGE, ASSISTANT_MESSAGE],
    cursor: null,
    running: false,
  };
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

const renderChat = () =>
  render(
    <CodingAgentSessionIdsProvider project="p" sessionId="s">
      <PendingCommentsProvider sessionId="s">
      <AgentCodeChat project="p" sessionId="s" modelId="m" modelThinking={modelThinking} />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );

const textarea = () => screen.getByTestId("chat-input") as HTMLTextAreaElement;
const submitForm = () => {
  const form = textarea().closest("form");
  if (!form) throw new Error("composer form not found");
  fireEvent.submit(form);
};
const clickPencil = (messageId: string) => {
  const pencils = screen.getAllByTestId("edit-user-message");
  const index = messageId === "u1" ? 0 : pencils.length - 1;
  fireEvent.click(pencils[index]!);
};

describe("AgentCodeChat Message Edit", () => {
  it("loads the edited Message and its skill chips into the composer", async () => {
    renderChat();
    await screen.findByTestId("edit-user-message");

    clickPencil("u1");

    expect(textarea().value).toBe("original question");
    expect(screen.getByLabelText("Selected skills").textContent).toContain("archify");
    expect(screen.getByTestId("edit-message-banner").textContent).toContain(
      "1 later message will be discarded on send",
    );
  });

  it("counts only visible message blocks after the edited Message when cycles and reasoning exist", async () => {
    seam.snapshot = {
      messages: [
        USER_MESSAGE,
        { id: "r1", role: "reasoning", content: "plan" },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "t1",
              type: "function",
              function: {
                name: "bash",
                arguments: JSON.stringify({ command: "ls" }),
              },
            },
          ],
        },
        { id: "res1", role: "tool", toolCallId: "t1", content: "file" },
        { id: "u2", role: "user", content: "second question" },
        { id: "r2", role: "reasoning", content: "think again" },
        { id: "u3", role: "user", content: "third question" },
        { id: "r3", role: "reasoning", content: "only thinking" },
      ],
      cursor: null,
      running: false,
    };
    const { container } = renderChat();
    await screen.findByText("second question");

    clickPencil("u1");

    expect(screen.getByTestId("edit-message-banner").textContent).toContain(
      "2 later messages will be discarded on send",
    );
    expect(container.querySelectorAll('[data-abandoned="true"]')).toHaveLength(
      5,
    );
  });

  it("sends the branch with the submit and leaves the edit mode", async () => {
    renderChat();
    await screen.findByTestId("edit-user-message");
    clickPencil("u1");

    submitForm();

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    const body = seam.requests.run[0]!;
    expect(body.forwardedProps).toEqual({ branchFromMessageId: "u1" });
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.at(-1)).toMatchObject({
      role: "user",
      content: "/skill:archify\n\noriginal question",
    });
    await waitFor(() => expect(screen.queryByTestId("edit-message-banner")).toBeNull());
  });

  it("keeps the edited text and the edit mode when the worker refuses the rewind", async () => {
    seam.runResponse = () =>
      HttpResponse.json(
        { error: "Cannot edit a message while the agent is running" },
        { status: 409 },
      );
    renderChat();
    await screen.findByTestId("edit-user-message");
    clickPencil("u1");

    submitForm();

    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    // The run never reached the worker (a session it is still running): the
    // edited text returns to the composer and the edit banner stays, so the
    // refusal is acted on instead of retyped.
    await waitFor(() => {
      expect(textarea().value).toBe("original question");
    });
    expect(screen.getByTestId("edit-message-banner")).toBeDefined();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /Cannot edit a message while the agent is running/,
      ),
    );
  });

  it("parks the current draft while editing and puts it back on cancel", async () => {
    renderChat();
    await screen.findByTestId("edit-user-message");
    fireEvent.change(textarea(), { target: { value: "a draft I was writing" } });

    clickPencil("u1");
    expect(textarea().value).toBe("original question");

    fireEvent.click(screen.getByLabelText("Cancel edit"));

    expect(textarea().value).toBe("a draft I was writing");
    expect(screen.queryByTestId("edit-message-banner")).toBeNull();
  });

  it("keeps text typed while editing instead of clobbering it with the parked draft", async () => {
    renderChat();
    await screen.findByTestId("edit-user-message");
    fireEvent.change(textarea(), { target: { value: "draft before editing" } });
    clickPencil("u1");

    // Retyped during the edit: cancelling must not discard it.
    fireEvent.change(textarea(), { target: { value: "typed while editing" } });
    fireEvent.click(screen.getByLabelText("Cancel edit"));

    expect(textarea().value).toBe("typed while editing");
    expect(screen.queryByTestId("edit-message-banner")).toBeNull();
  });

  it("closes the edit on Escape, keeping the parked draft", async () => {
    renderChat();
    await screen.findByTestId("edit-user-message");
    fireEvent.change(textarea(), { target: { value: "draft" } });
    clickPencil("u1");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(textarea().value).toBe("draft");
    expect(screen.queryByTestId("edit-message-banner")).toBeNull();
  });

  it("offers no pencil while a turn is running", async () => {
    seam.snapshot = {
      messages: [USER_MESSAGE, ASSISTANT_MESSAGE],
      cursor: null,
      running: true,
    };
    renderChat();

    await screen.findByText("original question");
    expect(screen.queryByTestId("edit-user-message")).toBeNull();
  });

  it("forwards renderKeyByMessageId from useCodingAgent to AgentConversation", async () => {
    seam.snapshot = { messages: [], cursor: null, running: false };
    let stream: ControllableSse | null = null;
    seam.runResponse = () => {
      stream = makeControllableSse();
      return stream.response;
    };
    const { container } = renderChat();
    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );

    fireEvent.change(textarea(), { target: { value: "hello from user" } });
    submitForm();
    await waitFor(() => expect(seam.requests.run).toHaveLength(1));
    await waitFor(() => {
      expect(container.querySelector('[data-role="user"]')?.textContent).toContain(
        "hello from user",
      );
    });
    const userBefore = container.querySelector('[data-role="user"]');
    const blockBefore = userBefore?.parentElement ?? null;
    expect(userBefore).not.toBeNull();
    expect(blockBefore).not.toBeNull();

    const workerUuid = "11111111-1111-4111-8111-111111111111";
    act(() => {
      stream!.push({ type: "RUN_STARTED", threadId: "s", runId: "r" });
      stream!.push({
        type: "MESSAGES_SNAPSHOT",
        messages: [{ id: workerUuid, role: "user", content: "hello from user" }],
      });
      stream!.push({ type: "RUN_FINISHED", threadId: "s", runId: "r" });
      stream!.close();
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Send message").getAttribute("type")).toBe("submit"),
    );
    // The block key follows the optimistic reconciliation map: the persisted
    // UUID maps back to the initial optimistic key, keeping the bubble mounted.
    const userAfter = container.querySelector('[data-role="user"]');
    expect(userAfter).toBe(userBefore);
    expect(userAfter?.parentElement).toBe(blockBefore);
  });
});
