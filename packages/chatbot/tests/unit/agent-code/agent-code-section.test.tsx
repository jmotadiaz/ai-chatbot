/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AgentCodeSection } from "@/components/layout/sidebar/agent-code-section";

// react-collapsed observes size with ResizeObserver (which does not exist in jsdom).
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const mocks = vi.hoisted(() => ({
  pathname: "/",
  push: vi.fn(),
  sessions: vi.fn(),
  create: vi.fn(),
  sessionsVersion: 0,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/app/providers", () => ({
  useSidebarContext: () => ({
    setShowSidebar: () => {},
    readMemory: () => ({ content: null, scrollTop: 0, sessions: {} }),
    updateMemory: () => {},
    sessionsVersion: mocks.sessionsVersion,
  }),
}));

vi.mock("@/lib/features/code/actions", () => ({
  createCodingAgentSession: (project: string) => mocks.create(project),
}));

vi.mock("@/lib/features/code/session-fetchers", () => ({
  fetchRecentSessions: (input: { project: string; limit: number }) =>
    mocks.sessions(input),
}));

const session = (i: number) => ({
  id: `id-${i}`,
  sessionId: `session-${i}`,
  label: `Label ${i}`,
  updatedAt: new Date(),
});

type SessionRow = {
  id: string;
  sessionId: string;
  label: string | null;
  updatedAt: Date;
};

const pageOf = (...sessions: SessionRow[]) => sessions;

// react-collapsed asks for aria-controls on a stable id; we pass it via data-id
const projectItem = (name: string) =>
  document.querySelector(
    `[data-testid="agent-project-item"][aria-label="${name}"]`,
  );

describe("AgentCodeSection", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mocks.pathname = "/";
  });

  it("renders every project from props", () => {
    render(<AgentCodeSection projects={["alpha", "beta"]} />);
    expect(projectItem("alpha")).not.toBeNull();
    expect(projectItem("beta")).not.toBeNull();
  });

  it("lazy-loads the sessions of an expanded project with limit 10", async () => {
    mocks.sessions.mockResolvedValue(pageOf(session(1), session(2)));
    mocks.pathname = "/chat/abc";
    const { getByRole } = render(
      <AgentCodeSection projects={["alpha", "beta"]} />,
    );

    fireEvent.click(getByRole("button", { name: "alpha" }));

    await waitFor(() => expect(mocks.sessions).toHaveBeenCalledWith({
        project: "alpha",
        limit: 10,
      }));
    // Session links point to the project's route.
    expect(
      document.querySelector('[data-testid="agent-session-link"][href="/agent/code/alpha/session-1"]'),
    ).not.toBeNull();
  });

  it("keeps only one project open at a time (exclusivity)", async () => {
    mocks.sessions.mockResolvedValue(pageOf());
    const { getByRole } = render(
      <AgentCodeSection projects={["alpha", "beta"]} />,
    );

    fireEvent.click(getByRole("button", { name: "alpha" }));
    fireEvent.click(getByRole("button", { name: "beta" }));

    const alpha = getByRole("button", { name: "alpha" });
    const beta = getByRole("button", { name: "beta" });
    await waitFor(() => expect(beta.getAttribute("aria-expanded")).toBe("true"));
    expect(alpha.getAttribute("aria-expanded")).toBe("false");
    expect(mocks.sessions).toHaveBeenCalledTimes(2);
  });

  it("highlights the project and session of the current route", async () => {
    mocks.sessions.mockResolvedValue(pageOf(session(1), session(2)));
    mocks.pathname = "/agent/code/alpha/session-1";
    render(<AgentCodeSection projects={["alpha", "beta"]} />);

    await waitFor(() =>
      expect(mocks.sessions).toHaveBeenCalledWith({
        project: "alpha",
        limit: 10,
      }),
    );
    const projectRow = window.document.querySelector(
      '[data-testid="agent-project-item"][aria-label="alpha"]',
    );
    expect(projectRow?.getAttribute("data-current")).toBe("true");

    const activeLink = window.document.querySelector(
      '[data-testid="agent-session-link"][href="/agent/code/alpha/session-1"]',
    );
    expect(activeLink?.closest('[data-active="true"]')).not.toBeNull();
  });

  it("renders the label or falls back to the session id", async () => {
    mocks.sessions.mockResolvedValue(pageOf({ ...session(1), label: null }));
    render(<AgentCodeSection projects={["alpha"]} />);
    fireEvent.click(document.querySelector('[aria-label="alpha"]')!);

    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="agent-session-link"]')?.textContent,
      ).toContain("session-1");
    });
  });

  it("creates a session and navigates on the + button", async () => {
    mocks.create.mockResolvedValue({ sessionId: "brand-new" });
    render(<AgentCodeSection projects={["alpha"]} />);

    fireEvent.click(
      document.querySelector('[data-testid="agent-new-session"]')!,
    );

    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("alpha"));
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith(
        "/agent/code/alpha/brand-new",
      ),
    );
  });

  it("auto-expands the project of the route on mount and on navigation", async () => {
    mocks.sessions.mockResolvedValue(pageOf());
    mocks.pathname = "/agent/code/beta/session-9";
    const { rerender } = render(
      <AgentCodeSection projects={["alpha", "beta"]} />,
    );

    await waitFor(() =>
      expect(mocks.sessions).toHaveBeenCalledWith({
        project: "beta",
        limit: 10,
      }),
    );

    // Navigation to another session (pathname change) → it sends the route.
    mocks.sessions.mockClear();
    mocks.pathname = "/agent/code/alpha/session-3";
    rerender(<AgentCodeSection projects={["alpha", "beta"]} />);

    await waitFor(() =>
      expect(mocks.sessions).toHaveBeenCalledWith({
        project: "alpha",
        limit: 10,
      }),
    );
  });

  it("lists a new session once its first turn names it, without navigating", async () => {
    mocks.sessions.mockResolvedValue(pageOf());
    mocks.pathname = "/agent/code/alpha/session-1";
    const { rerender } = render(<AgentCodeSection projects={["alpha"]} />);
    await waitFor(() =>
      expect(document.body.textContent).toContain("No sessions yet"),
    );

    mocks.sessions.mockResolvedValue(pageOf(session(1)));
    mocks.sessionsVersion += 1;
    rerender(<AgentCodeSection projects={["alpha"]} />);

    await waitFor(() =>
      expect(document.body.textContent).toContain("Label 1"),
    );
  });

  it("links to the full Session History through See all", async () => {
    mocks.sessions.mockResolvedValue(pageOf(session(1)));
    render(<AgentCodeSection projects={["alpha"]} />);

    fireEvent.click(document.querySelector('[aria-label="alpha"]')!);

    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="agent-sessions-see-all"]'),
      ).not.toBeNull(),
    );
    expect(
      document
        .querySelector('[data-testid="agent-sessions-see-all"]')
        ?.getAttribute("href"),
    ).toBe("/agent/code/alpha/history");
  });

  it("hides See all when the project has no sessions", async () => {
    mocks.sessions.mockResolvedValue(pageOf());
    render(<AgentCodeSection projects={["alpha"]} />);

    fireEvent.click(document.querySelector('[aria-label="alpha"]')!);

    await waitFor(() =>
      expect(document.body.textContent).toContain("No sessions yet"),
    );
    expect(
      document.querySelector('[data-testid="agent-sessions-see-all"]'),
    ).toBeNull();
  });

  it("shows the empty and loading states", async () => {
    mocks.sessions.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(pageOf()), 50);
        }),
    );
    render(<AgentCodeSection projects={["alpha"]} />);

    fireEvent.click(document.querySelector('[aria-label="alpha"]')!);
    await waitFor(() =>
      expect(document.body.textContent).toContain("Loading sessions"),
    );

    await waitFor(() =>
      expect(document.body.textContent).toContain("No sessions yet"),
    );
  });
});