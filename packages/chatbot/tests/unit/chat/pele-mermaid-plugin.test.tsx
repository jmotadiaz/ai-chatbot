/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, waitFor } from "@testing-library/react";
import { PeleError } from "pele/lazy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPeleMermaidPlugin,
  peleMermaid,
} from "@/components/chat/pele-mermaid-plugin";
import { Response } from "@/components/chat/response";

class ImmediateIntersectionObserver {
  private readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }

  unobserve() {}
  disconnect() {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", ImmediateIntersectionObserver);
  // jsdom logs "Not implemented" when Pele probes canvas 2D for text width;
  // returning null lets Pele fall back cleanly to its table measurer.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("peleMermaid Streamdown plugin", () => {
  it("renders valid Mermaid diagrams to Pele SVG with isolated idPrefix", async () => {
    const instance = peleMermaid.getMermaid();
    const { svg } = await instance.render(
      "diagram-1",
      'flowchart LR\n  A["UI (React)"] --> B["Worker"]',
    );

    expect(svg).toContain("<svg");
    expect(svg).toContain('class="pele pele-flowchart"');
    expect(svg).toContain("UI (React)");
    expect(svg).toContain("Worker");
  });

  it("renders sequence diagrams lazily via pele/lazy", async () => {
    const instance = createPeleMermaidPlugin().getMermaid();
    const { svg } = await instance.render(
      "seq-1",
      "sequenceDiagram\n  Client->>Worker: sendPrompt\n  Worker-->>Client: SSE",
    );

    expect(svg).toContain('class="pele pele-sequence"');
    expect(svg).toContain("sendPrompt");
  });

  it("throws PeleError on invalid Mermaid syntax so Streamdown can fall back", async () => {
    const instance = peleMermaid.getMermaid();
    await expect(
      instance.render("bad-1", "not a mermaid diagram at all"),
    ).rejects.toBeInstanceOf(PeleError);
  });

  it("strips click links by default for strict safety", async () => {
    const instance = peleMermaid.getMermaid();
    const { svg } = await instance.render(
      "link-1",
      'flowchart LR\n  A["Node"]\n  click A "https://example.com"',
    );

    expect(svg).not.toContain("https://example.com");
    expect(svg).not.toContain("<a ");
  });

  it("renders fenced mermaid blocks inside Response through Pele", async () => {
    const markdown = [
      "```mermaid",
      "flowchart LR",
      '  A["Client"] --> B["Bridge"]',
      "```",
    ].join("\n");

    const view = render(<Response>{markdown}</Response>);

    const svg = await waitFor(
      () => {
        const el = view.container.querySelector(
          '[data-streamdown="mermaid"] svg.pele',
        );
        expect(el).not.toBeNull();
        return el as SVGElement;
      },
      { timeout: 3000 },
    );

    expect(svg.classList.contains("pele-flowchart")).toBe(true);
    expect(svg.textContent).toContain("Client");
    expect(svg.textContent).toContain("Bridge");
  });

  it("shows Streamdown error fallback when Mermaid syntax is invalid", async () => {
    const markdown = ["```mermaid", "invalid syntax ::: ???", "```"].join("\n");

    const view = render(<Response>{markdown}</Response>);

    await waitFor(
      () => {
        expect(view.container.textContent).toContain("Mermaid Error:");
      },
      { timeout: 3000 },
    );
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
