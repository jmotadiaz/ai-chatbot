import {
  Children,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  project: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/features/auth/with-auth/hoc", () => ({
  withAuth:
    <P,>(Component: (props: P) => unknown) =>
    (props: P) =>
      Component({ ...props, user: { id: "user-1" } }),
}));

// Page-wiring suite (ADR 0013): the double fixes the project row so the test
// covers how the page maps its fields into ChatLayout's chatConfig (including
// refinePromptMode). The real DB-backed getProjectById query and its ownership
// scoping are outside this suite's guarantee.
vi.mock("@/lib/features/project/queries", () => ({
  getProjectById: vi.fn(async () => mockState.project ?? null),
}));

vi.mock("@/components/layout/sidebar/sidebar", () => ({ Sidebar: () => null }));
vi.mock("@/components/chat/lifecycle-shell", () => ({
  ChatLifecycleShell: () => null,
}));
vi.mock("@/app/(chat)/chat-layout", () => ({ ChatLayout: () => null }));
// Doubles only the catalog fetch so the page renders deterministically; the
// real Gateway catalog request and its failure handling are covered elsewhere.
vi.mock("@/lib/infrastructure/ai/catalog", () => ({
  fetchPublicModelCatalog: async () => [],
}));

import ProjectChatPage from "@/app/(chat)/project/[id]/chat/page";
import { ChatLayout } from "@/app/(chat)/chat-layout";

const loadProjectChatConfig = async (hasPromptRefiner: boolean) => {
  mockState.project = {
    id: "project-1",
    userId: "user-1",
    name: "Project",
    systemPrompt: "Project system prompt",
    hasPromptRefiner,
    isActive: true,
    defaultModel: null,
    defaultTemperature: null,
    defaultTopP: null,
    defaultTopK: null,
    webSearchNumResults: null,
  };
  const page = ProjectChatPage as unknown as (props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<Record<string, string>>;
  }) => Promise<ReactElement<{ children: ReactNode }>>;
  const tree = await page({
    params: Promise.resolve({ id: "project-1" }),
    searchParams: Promise.resolve({}),
  });
  const layout = Children.toArray(tree.props.children).find(
    (child): child is ReactElement<ComponentProps<typeof ChatLayout>> =>
      isValidElement(child) && child.type === ChatLayout,
  );
  return layout!.props.chatConfig;
};

afterEach(() => {
  mockState.project = null;
});

describe("project chat page refine mode", () => {
  it("uses chat mode when the project enables the prompt refiner", async () => {
    const config = await loadProjectChatConfig(true);

    expect(config.refinePromptMode).toBe("chat");
  });

  it("omits the refine mode when the project disables the prompt refiner", async () => {
    const config = await loadProjectChatConfig(false);

    expect(config.refinePromptMode).toBeUndefined();
  });
});
