/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, fireEvent } from "@testing-library/react";
import type { ToolCallGroup as Group } from "@/lib/features/code/types";

vi.mock("@/lib/features/code/actions", () => ({
  getSubagentSessionAction: vi.fn(async () => ({ error: "not found" })),
}));
vi.mock("@/lib/features/code/file-browser/highlight", () => ({
  DARK_THEME: "github-dark",
  LIGHT_THEME: "github-light",
  tokenize: vi.fn(async (c: string) => c.split("\n").map((l) => [{ content: l || "\n", color: "#000" }])),
}));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));

const { ToolCallDetail } = await import("@/components/code/tool-call-detail");

const base: Group = {
  id: "t1",
  name: "bash",
  args: '{"command":"ls -la"}',
  status: "ok",
  summary: "ls -la",
};

afterEach(cleanup);

describe("ToolCallDetail", () => {
  it("renders Parameters label and highlighted args", async () => {
    const { findByText } = render(<ToolCallDetail group={base} />);
    expect(await findByText("Parameters")).toBeDefined();
    expect(await findByText(/ls -la/)).toBeDefined();
  });

  it("renders Result when result exists", async () => {
    const { findByText } = render(<ToolCallDetail group={{ ...base, result: "hello world" }} />);
    expect(await findByText("Result")).toBeDefined();
    expect(await findByText(/hello world/)).toBeDefined();
  });

  it("does not render Result when result is undefined", async () => {
    const { queryByText } = render(<ToolCallDetail group={base} />);
    // wait a tick for mocks
    await new Promise((r) => setTimeout(r, 0));
    expect(queryByText("Result")).toBeNull();
  });

  it("clamps long result to 10 lines and toggles between Show more and Show less", async () => {
    const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    const { findByText, getByText, queryByText } = render(
      <ToolCallDetail group={{ ...base, result: long }} />,
    );
    const toggle = await findByText("Show more");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // only first 10 lines visible initially
    expect(queryByText("line 15")).toBeNull();

    fireEvent.click(toggle);
    expect(await findByText("line 15")).toBeDefined();
    const showLess = getByText("Show less");
    expect(showLess.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(showLess);
    expect(await findByText("Show more")).toBeDefined();
    expect(queryByText("line 15")).toBeNull();
  });

  it("shows content of 10 lines or less in full without a toggle", async () => {
    const medium = Array.from({ length: 10 }, (_, i) => `row ${i}`).join("\n");
    const { findByText, queryByText } = render(
      <ToolCallDetail group={{ ...base, result: medium }} />,
    );
    expect(await findByText("row 9")).toBeDefined();
    expect(queryByText("Show more")).toBeNull();
  });

  it("clamps long parameters with its own independent Show more / Show less control", async () => {
    const longArgs = JSON.stringify(
      { files: Array.from({ length: 60 }, (_, i) => `file-${i}.ts`) },
      null,
      2,
    );
    const { findAllByText, findByText, getAllByText, queryByText } = render(
      <ToolCallDetail group={{ ...base, args: longArgs, result: "short result" }} />,
    );

    const moreButtons = await findAllByText("Show more");
    // short result must not render its own toggle
    expect(moreButtons).toHaveLength(1);
    expect(queryByText("short result")).not.toBeNull();

    fireEvent.click(moreButtons[0]);
    expect(await findByText(/file-50\.ts/)).toBeDefined();

    fireEvent.click(getAllByText("Show less")[0]);
    expect((await findAllByText("Show more")).length).toBe(1);
    expect(queryByText(/file-50\.ts/)).toBeNull();
  });

  it("clamps single-line content exceeding the character threshold", async () => {
    const longLine = "x".repeat(3000);
    const { findAllByText, queryByText } = render(
      <ToolCallDetail group={{ ...base, args: longLine, result: longLine }} />,
    );
    const buttons = await findAllByText("Show more");
    expect(buttons).toHaveLength(2);
    expect(queryByText(longLine)).toBeNull();
  });

  it("renders short input and output in full without Show more controls", async () => {
    const { queryByText, findByText } = render(
      <ToolCallDetail group={{ ...base, result: "short output" }} />,
    );
    expect(await findByText(/ls -la/)).toBeDefined();
    expect(await findByText("short output")).toBeDefined();
    expect(queryByText("Show more")).toBeNull();
    expect(queryByText("Show less")).toBeNull();
  });

  it("has left border container class", async () => {
    const { container } = render(<ToolCallDetail group={base} />);
    await new Promise((r) => setTimeout(r, 0));
    const borderEl = container.querySelector(".border-l-2");
    expect(borderEl).not.toBeNull();
    expect(borderEl?.className).toContain("border-zinc-300");
  });

  it("shows placeholder when args empty", async () => {
    const { findByText } = render(<ToolCallDetail group={{ ...base, args: "" }} />);
    expect(await findByText("(no parameters)")).toBeDefined();
  });
});
