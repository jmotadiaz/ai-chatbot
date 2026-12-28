/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/features/code/hooks/use-coding-agent", () => ({
  useCodingAgent: vi.fn(() => ({
    projection: { blocks: [], turnFilesByBlockId: new Map() },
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

afterEach(cleanup);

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
});
