/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Response } from "@/components/chat/response";
import { AgentResponse } from "@/components/code/agent-response";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

beforeEach(() => {
  window.localStorage.clear();
  // jsdom logs "Not implemented" when Pele probes canvas 2D for text width;
  // returning null lets Pele fall back cleanly to its built-in table measurer.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function parseViewBox(svg: Element): [number, number, number, number] {
  const raw = svg.getAttribute("viewBox") ?? "";
  const parts = raw.split(/\s+/).map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0];
}

function mockSvgGeometry(viewport: HTMLElement, svg: SVGElement) {
  const width = Number(svg.getAttribute("width")) || 400;
  const height = Number(svg.getAttribute("height")) || 200;
  Object.defineProperty(viewport, "clientWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: height,
  });
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
}

function dispatchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup",
  init: { pointerId: number; clientX: number; clientY: number; isPrimary?: boolean },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: 0,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId });
  Object.defineProperty(event, "pointerType", { value: "touch" });
  Object.defineProperty(event, "isPrimary", { value: init.isPrimary ?? true });
  target.dispatchEvent(event);
}

describe("PeleMermaidBlock inside Response", () => {
  it("renders fenced mermaid blocks with Pele and keeps normal code blocks intact", async () => {
    const markdown = [
      "Inline `code()` stays inline.",
      "",
      "```mermaid",
      "flowchart LR",
      '  A["Client (UI)"] --> B["Worker"]',
      "```",
      "",
      "```ts",
      "const value = 42;",
      "```",
    ].join("\n");

    const view = render(<Response>{markdown}</Response>);

    const svg = await waitFor(
      () => {
        const el = view.container.querySelector(
          '[data-streamdown="mermaid-block"] [data-streamdown="mermaid"] svg.pele',
        );
        expect(el).not.toBeNull();
        return el as SVGElement;
      },
      { timeout: 3000 },
    );

    expect(svg.classList.contains("pele-flowchart")).toBe(true);
    expect(svg.textContent).toContain("Client (UI)");
    expect(svg.textContent).toContain("Worker");
    // Pele sets touch-action: pan-y when unzoomed so vertical page scrolling stays free.
    expect(svg.style.touchAction).toBe("pan-y");

    // Non-mermaid fenced code blocks still pass through to Streamdown's code plugin.
    await waitFor(() => {
      const codeBlock = view.container.querySelector(
        '[data-streamdown="code-block"]',
      );
      expect(codeBlock).not.toBeNull();
      expect(codeBlock?.textContent).toContain("const value = 42;");
    });

    const inlineCode = view.container.querySelector(
      '[data-streamdown="inline-code"]',
    );
    expect(inlineCode?.textContent).toBe("code()");
  });

  it("supports two-finger pinch-to-zoom and button zoom/reset via Pele enableZoom", async () => {
    const markdown = [
      "```mermaid",
      "sequenceDiagram",
      "  Client->>Worker: sendPrompt",
      "  Worker-->>Client: SSE",
      "```",
    ].join("\n");

    const view = render(<Response>{markdown}</Response>);

    const svg = await waitFor(
      () => {
        const el = view.container.querySelector("svg.pele");
        expect(el).not.toBeNull();
        return el as SVGElement;
      },
      { timeout: 3000 },
    );
    const viewport = svg.parentElement as HTMLElement;
    mockSvgGeometry(viewport, svg);

    const [, , initialWidth] = parseViewBox(svg);
    expect(initialWidth).toBeGreaterThan(0);

    // Simulate a two-finger pinch-out gesture (two pointers spreading apart).
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      isPrimary: true,
    });
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 2,
      clientX: 200,
      clientY: 100,
      isPrimary: false,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 2,
      clientX: 300,
      clientY: 100,
      isPrimary: false,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      isPrimary: true,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 2,
      clientX: 300,
      clientY: 100,
      isPrimary: false,
    });

    const [, , pinchedWidth] = parseViewBox(svg);
    expect(pinchedWidth).toBeLessThan(initialWidth);
    expect(svg.style.touchAction).toBe("none");

    // Reset button restores full viewBox and pan-y scrolling.
    fireEvent.click(view.getByRole("button", { name: "Reset zoom and pan" }));
    const [, , resetWidth] = parseViewBox(svg);
    expect(resetWidth).toBeCloseTo(initialWidth, 1);
    expect(svg.style.touchAction).toBe("pan-y");

    // Zoom in button narrows the viewBox as well.
    fireEvent.click(view.getByRole("button", { name: "Zoom in" }));
    const [, , buttonZoomedWidth] = parseViewBox(svg);
    expect(buttonZoomedWidth).toBeLessThan(initialWidth);
  });

  it("strips click links by default and preserves the last valid SVG during broken updates", async () => {
    const valid = [
      "```mermaid",
      "flowchart LR",
      '  A["Node"]',
      '  click A "https://example.com"',
      "```",
    ].join("\n");

    const view = render(<Response>{valid}</Response>);

    const svg = await waitFor(
      () => {
        const el = view.container.querySelector("svg.pele");
        expect(el).not.toBeNull();
        return el as SVGElement;
      },
      { timeout: 3000 },
    );
    expect(svg.outerHTML).not.toContain("https://example.com");
    expect(svg.outerHTML).not.toContain("<a ");

    // Mid-stream partial edit with syntax error keeps the previous valid diagram.
    view.rerender(
      <Response>{"```mermaid\nflowchart LR\n  A -->\n```"}</Response>,
    );

    await waitFor(() => {
      expect(view.container.querySelector("svg.pele")).not.toBeNull();
      expect(view.container.textContent).not.toContain("Mermaid Error:");
    });
  });

  it("shows error fallback with code disclosure when initial Mermaid syntax is invalid", async () => {
    const markdown = ["```mermaid", "invalid syntax ::: ???", "```"].join("\n");
    const view = render(<Response>{markdown}</Response>);

    await waitFor(
      () => {
        expect(view.container.textContent).toContain("Mermaid Error:");
        expect(view.container.textContent).toContain("Show Code");
      },
      { timeout: 3000 },
    );
  });

  it("opens and closes the fullscreen dialog with Escape", async () => {
    const markdown = ["```mermaid", "flowchart LR", "  A --> B", "```"].join(
      "\n",
    );
    const view = render(<Response>{markdown}</Response>);

    await waitFor(() => {
      expect(view.container.querySelector("svg.pele")).not.toBeNull();
    });

    fireEvent.click(view.getByRole("button", { name: "View fullscreen" }));
    expect(
      view.getByRole("dialog", { name: "Mermaid diagram fullscreen" }),
    ).not.toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      view.queryByRole("dialog", { name: "Mermaid diagram fullscreen" }),
    ).toBeNull();
  });

  it("isolates diagram viewport clicks and double-clicks from Response Comments while keeping marker/frame comments reachable", async () => {
    const markdown = ["```mermaid", "flowchart LR", "  A --> B", "```"].join(
      "\n",
    );
    const view = render(
      <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
        <PendingCommentsProvider sessionId="s1">
          <AgentResponse messageId="m-1" turnNumber={1} responseComments={[]}>
            {markdown}
          </AgentResponse>
        </PendingCommentsProvider>
      </CodingAgentSessionIdsProvider>,
    );

    const svg = await waitFor(() => {
      const el = view.container.querySelector("svg.pele");
      expect(el).not.toBeNull();
      return el as SVGElement;
    });

    // Neither clicking nor double-clicking inside the SVG viewport opens a comment.
    fireEvent.click(svg);
    fireEvent.doubleClick(svg);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    // Single-clicking near the diagram on the outer card must not open a comment either.
    const block = view.container.querySelector(
      '[data-streamdown="mermaid-block"]',
    ) as HTMLElement;
    fireEvent.click(block);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    // Double-clicking the outer block frame opens the composer intentionally.
    fireEvent.doubleClick(block);
    await waitFor(() => {
      expect(view.getByPlaceholderText("Leave a comment…")).not.toBeNull();
    });

    // Close via Cancel, then verify single-clicking the block marker button opens it too.
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    fireEvent.click(
      view.getByRole("button", {
        name: "Add comment on block starting at line 1",
      }),
    );
    await waitFor(() => {
      expect(view.getByPlaceholderText("Leave a comment…")).not.toBeNull();
    });
  });

  it("defines --pele-* theme tokens for both light and dark modes in globals.css", () => {
    const globalsPath = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../app/globals.css",
    );
    const css = readFileSync(globalsPath, "utf8");

    const lightBlock = css.match(/:root\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    const darkBlock =
      css.match(/\[data-color-mode='dark'\]\s*\{[\s\S]*?\n\}/)?.[0] ?? "";

    for (const token of [
      "--pele-bg:",
      "--pele-fg:",
      "--pele-surface:",
      "--pele-border:",
      "--pele-line:",
      "--pele-accent:",
    ]) {
      expect(lightBlock).toContain(token);
      expect(darkBlock).toContain(token);
    }
  });
});
