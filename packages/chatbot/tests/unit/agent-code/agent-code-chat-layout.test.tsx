/** @vitest-environment jsdom */
import { beforeEach, describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, act } from "@testing-library/react";
import { AgentCodeChatLayout } from "@/components/code/agent-code-chat-layout";

const mocks = vi.hoisted(() => ({
  onFirstPrompt: null as null | ((label: string) => void),
}));

vi.mock("@/components/code/agent-code-chat", () => ({
  AgentCodeChat: (props: { onFirstPrompt?: (label: string) => void }) => {
    mocks.onFirstPrompt = props.onFirstPrompt ?? null;
    return null;
  },
}));
vi.mock("@/lib/features/code/hooks/use-coding-agent-session-capabilities", () => ({
  useCodingAgentSessionCapabilities: () => ({
    modelId: "model-a",
    setModelId: vi.fn(),
    isLoadingModel: false,
    level: null,
    setLevel: vi.fn(),
    skills: [],
    isLoadingSkills: false,
    skillsError: null,
    prompts: [],
    sessions: [],
    isLoadingPrompts: false,
    promptsError: null,
  }),
}));
vi.mock("@/lib/features/code/hooks/use-create-coding-agent-session", () => ({
  useCreateCodingAgentSession: () => ({
    isCreatingSession: false,
    createNewSession: vi.fn(),
  }),
}));
vi.mock("@/components/code/file-browser/file-browser-entry-button", () => ({
  FileBrowserEntryButton: () => null,
}));
vi.mock("@/components/layout/header/logo", () => ({
  Logo: () => null,
}));
vi.mock("@/components/layout/header/theme-toggle", () => ({
  ThemeToggle: () => null,
}));

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  mocks.onFirstPrompt = null;
});

const renderLayout = (label: string | null) =>
  render(
    <AgentCodeChatLayout
      project="p"
      sessionId="s"
      availableModels={["model-a", "model-b"]}
      modelThinking={new Map()}
      bootstrap={{
        label,
        snapshot: null,
        modelId: null,
        thinking: null,
        skills: null,
        prompts: null,
        promptSessions: null,
      }}
    />,
  );

const title = () => screen.getByTestId("header-title").textContent;

describe("AgentCodeChatLayout header title", () => {
  it("shows the stored label without its Markdown heading mark", () => {
    renderLayout("## Rama — obligatorio");
    expect(title()).toBe("Rama — obligatorio");
  });

  it("names a new session after its first prompt", () => {
    renderLayout(null);
    expect(title()).toBe("New session");

    act(() => mocks.onFirstPrompt?.("Run the linter"));
    expect(title()).toBe("Run the linter");
  });

  it("marks a label that was cut at its maximum length", () => {
    renderLayout("a".repeat(80));
    expect(title()).toBe(`${"a".repeat(80)}…`);
  });
});
