/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const mock = vi.hoisted(() => ({
  projection: {
    blocks: [],
    turnFilesByBlockId: new Map(),
  } as {
    blocks: unknown[];
    turnFilesByBlockId: Map<string, { path: string; status: string }[]>;
    commentThreads?: unknown[];
    commentCardsByUserMessageId?: Map<string, unknown[]>;
  },
}));

vi.mock("@/lib/features/code/hooks/use-coding-agent", () => ({
  useCodingAgent: vi.fn(() => ({
    projection: mock.projection,
    isRunning: false,
    status: { kind: "idle" },
    error: null,
  })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
// Header building blocks pull app-level providers (next-auth) and server
// actions (DB) into the jsdom environment.
vi.mock("@/app/providers", () => ({
  useSidebarContext: () => ({
    showSidebar: false,
    setShowSidebar: () => {},
    toggleSidebar: () => {},
  }),
}));
vi.mock("@/app/actions/theme", () => ({ updateTheme: vi.fn() }));

const { SubagentSessionView } = await import("@/components/code/subagent-session-view");
const { useCodingAgent } = await import("@/lib/features/code/hooks/use-coding-agent");

afterEach(() => {
  cleanup();
  mock.projection = {
    blocks: [],
    turnFilesByBlockId: new Map(),
    commentThreads: [],
    commentCardsByUserMessageId: new Map(),
  };
});

describe("SubagentSessionView", () => {
  it("feeds the hook in readonly mode with sub session and parent ids, without a model", () => {
    render(
      <SubagentSessionView project="proj" parentSessionId="p" subSessionId="c" />,
    );
    const args = vi.mocked(useCodingAgent).mock.calls[0]?.[0];
    expect(args).toEqual({
      mode: "readonly",
      project: "proj",
      sessionId: "c",
      parentSessionId: "p",
    });
    expect(args).not.toHaveProperty("modelId");
  });

  it("renders a back link to the parent session and no composer", () => {
    render(
      <SubagentSessionView project="proj" parentSessionId="p" subSessionId="c" />,
    );
    const back = screen.getByRole("link", { name: /main session/i });
    expect(back.getAttribute("href")).toBe("/agent/code/proj/p");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("builds file and turn-files links with the shown sub-session id", async () => {
    mock.projection = {
      blocks: [
        {
          kind: "response",
          id: "b1",
          message: {
            id: "a1",
            role: "assistant",
            content: "See [`src/a.ts`](file:src/a.ts)",
          },
        },
      ],
      turnFilesByBlockId: new Map([
        ["b1", [{ path: "src/a.ts", status: "modified" }]],
      ]),
    };
    render(
      <SubagentSessionView project="proj" parentSessionId="p" subSessionId="c" />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("agent-file-link").getAttribute("href"),
      ).toBe("/agent/code/proj/c/files?scope=tree&file=src%2Fa.ts");
    });
    const turnFiles = screen.getByTestId("turn-files-changed");
    expect(turnFiles.querySelector("a")?.getAttribute("href")).toBe(
      "/agent/code/proj/c/files?scope=uncommitted&file=src%2Fa.ts",
    );
  });

  it("never renders Comment Thread cards, badges or actions in read-only mode", async () => {
    const thread = {
      id: "t1",
      anchor: {
        kind: "file",
        path: "src/a.ts",
        startLine: 1,
        endLine: 1,
        excerpt: "const x = 1;",
      },
      resolved: false,
      messages: [
        {
          id: "m1",
          author: "user",
          text: "why?",
          userMessageId: "u1",
          timestamp: 1,
        },
      ],
    };
    const responseThread = {
      id: "t-response",
      anchor: {
        kind: "response",
        messageId: "a1",
        startLine: 1,
        endLine: 1,
        excerpt: "answer",
      },
      resolved: false,
      messages: [
        {
          id: "rm1",
          author: "user",
          text: "explain this",
          userMessageId: "u1",
          timestamp: 2,
        },
      ],
    };
    mock.projection = {
      blocks: [
        { kind: "user", id: "u1", message: { id: "u1", role: "user", content: "" } },
        {
          kind: "response",
          id: "a1",
          message: { id: "a1", role: "assistant", content: "answer" },
        },
      ],
      turnFilesByBlockId: new Map(),
      commentThreads: [thread, responseThread],
      commentCardsByUserMessageId: new Map([
        [
          "u1",
          [{ thread, userMessageId: "u1", exchange: thread.messages }],
        ],
      ]),
    };
    const { container } = render(
      <SubagentSessionView project="proj" parentSessionId="p" subSessionId="c" />,
    );

    await screen.findByText("answer");
    expect(screen.queryByTestId("comment-thread-cards")).toBeNull();
    expect(screen.queryByTestId("inline-comment-thread")).toBeNull();
    expect(screen.queryByTestId("comment-thread-panel")).toBeNull();
    expect(
      container.querySelector('[data-inline-thread-id="t-response"]'),
    ).toBeNull();
    expect(container.querySelector("[data-response-comment-block]")).toBeNull();
    expect(container.querySelector("[data-comment-marker]")).toBeNull();
    expect(screen.queryByTestId("user-comment-compact-header")).toBeNull();
    expect(screen.queryByText("Replying…")).toBeNull();
    expect(screen.queryByText("No reply")).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open file" })).toBeNull();
    expect(container.querySelector('[data-card-key]')).toBeNull();
  });
});

