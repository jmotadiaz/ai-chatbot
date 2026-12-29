/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SkillsPanel } from "@/components/code/skills-panel";

afterEach(() => cleanup());

const FILTER_TESTID = "skills-prompts-filter-input";

function renderPanel(overrides: Partial<Parameters<typeof SkillsPanel>[0]> = {}) {
  const props = {
    skills: [
      { name: "code-review", description: "Review code changes" },
      { name: "pdf-reader", description: "Review code changes" },
      { name: "deploy", description: "Ship to production" },
    ],
    selectedSkills: [] as string[],
    onToggle: vi.fn(),
    prompts: [
      { name: "summary", description: "Summarize", inputs: [] },
      { name: "pdf-export", description: "Summarize", inputs: [] },
    ],
    onPromptSelect: vi.fn(),
    ...overrides,
  };
  render(<SkillsPanel {...props} />);
  return props;
}

describe("SkillsPanel filter", () => {
  it("filters by name only, case-insensitive substring; empty shows all", () => {
    renderPanel();
    const input = screen.getByTestId(FILTER_TESTID);

    // Empty: everything visible.
    expect(screen.getByRole("button", { name: "code-review" })).toBeDefined();
    expect(screen.getByRole("button", { name: "pdf-reader" })).toBeDefined();
    expect(screen.getByRole("button", { name: "deploy" })).toBeDefined();

    // Match by name only: "review" is in pdf-reader's description but not in
    // its name, so only code-review remains.
    fireEvent.change(input, { target: { value: "PDF" } });
    expect(screen.queryByRole("button", { name: "code-review" })).toBeNull();
    expect(screen.getByRole("button", { name: "pdf-reader" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "deploy" })).toBeNull();

    fireEvent.change(input, { target: { value: "review" } });
    expect(screen.getByRole("button", { name: "code-review" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "pdf-reader" })).toBeNull();
  });

  it("shows a distinct no-results state and clears with the X button", () => {
    renderPanel();
    const input = screen.getByTestId(FILTER_TESTID) as HTMLInputElement;

    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.getByText('No results for "zzz".')).toBeDefined();
    fireEvent.click(screen.getByLabelText("Clear filter"));
    expect(input.value).toBe("");
    expect(screen.getByRole("button", { name: "code-review" })).toBeDefined();
  });

  it("Enter selects the first match and keeps the list in place", () => {
    const props = renderPanel();
    const input = screen.getByTestId(FILTER_TESTID);

    fireEvent.change(input, { target: { value: "pdf" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onToggle).toHaveBeenCalledWith("pdf-reader");
    expect(screen.getByTestId(FILTER_TESTID)).toBeDefined();
  });

  it("Enter does nothing with zero results", () => {
    const props = renderPanel();
    const input = screen.getByTestId(FILTER_TESTID);

    fireEvent.change(input, { target: { value: "zzz" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onToggle).not.toHaveBeenCalled();
  });

  it("shares one input between tabs: switching keeps query, focus node and filters", () => {
    renderPanel();

    const skillsInput = screen.getByTestId(FILTER_TESTID) as HTMLInputElement;
    fireEvent.change(skillsInput, { target: { value: "pdf" } });
    expect(screen.queryByRole("button", { name: "deploy" })).toBeNull();

    // Switching tabs does not unmount the input: same node, same query, and
    // the virtual keyboard does not close and reopen.
    fireEvent.click(screen.getByRole("tab", { name: "Prompts" }));
    const promptsInput = screen.getByTestId(FILTER_TESTID) as HTMLInputElement;
    expect(promptsInput).toBe(skillsInput);
    expect(promptsInput.value).toBe("pdf");
    expect(promptsInput.getAttribute("aria-label")).toBe("Filter prompts");
    expect(screen.getByRole("button", { name: "pdf-export" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "summary" })).toBeNull();

    // Back to Skills: the query is still there.
    fireEvent.click(screen.getByRole("tab", { name: "Skills" }));
    const backInput = screen.getByTestId(FILTER_TESTID) as HTMLInputElement;
    expect(backInput).toBe(skillsInput);
    expect(backInput.value).toBe("pdf");
    expect(screen.getByRole("button", { name: "pdf-reader" })).toBeDefined();
  });

  it("keeps focus in the filter input when switching tabs", () => {
    renderPanel();

    const input = screen.getByTestId(FILTER_TESTID) as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    // Without retention, the tap would move focus to the tab button and the
    // virtual keyboard would close.
    fireEvent.click(screen.getByRole("tab", { name: "Prompts" }));
    expect(document.activeElement).toBe(screen.getByTestId(FILTER_TESTID));
  });

  it("filters prompts and Enter opens the first match", () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "Prompts" }));
    const input = screen.getByTestId(FILTER_TESTID);

    fireEvent.change(input, { target: { value: "PDF" } });
    expect(screen.getByRole("button", { name: "pdf-export" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "summary" })).toBeNull();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(props.onPromptSelect).toHaveBeenCalledWith("pdf-export");
  });
});

describe("SkillsPanel descriptions", () => {
  const infoButton = (name: string) =>
    screen.getByRole("button", { name: `Description of ${name}` });

  it("reveals one description at a time without selecting the skill", () => {
    const props = renderPanel();
    expect(screen.queryByText("Ship to production")).toBeNull();

    fireEvent.click(infoButton("deploy"));
    expect(screen.getByText("Ship to production")).toBeDefined();
    expect(infoButton("deploy").getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(infoButton("code-review"));
    expect(screen.getByText("Review code changes")).toBeDefined();
    expect(screen.queryByText("Ship to production")).toBeNull();

    fireEvent.click(infoButton("code-review"));
    expect(screen.queryByText("Review code changes")).toBeNull();
    expect(props.onToggle).not.toHaveBeenCalled();
  });
});
