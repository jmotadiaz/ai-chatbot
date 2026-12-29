/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { HeaderTitle } from "@/components/layout/header/header-title";

afterEach(() => {
  cleanup();
});

describe("HeaderTitle", () => {
  it("shows the context beside the title at every size, smaller on phones", () => {
    render(<HeaderTitle context="ai-chatbot">Fix the header</HeaderTitle>);

    const context = screen.getByText("ai-chatbot");
    // The context must not be hidden below the lg breakpoint: phones show
    // project and title together, at text-xs instead of text-sm.
    expect(context.parentElement?.className).not.toContain("hidden");
    // The context never shrinks: the (long, truncatable) title gives way.
    expect(context.parentElement?.className).toContain("shrink-0");
    const container = screen.getByTestId("header-title").parentElement;
    expect(container?.className).toContain("text-xs");
    expect(container?.className).toContain("lg:text-sm");
    expect(screen.getByTestId("header-title").textContent).toBe(
      "Fix the header",
    );
  });

  it("renders only the title when there is no context", () => {
    render(<HeaderTitle>ai-chatbot</HeaderTitle>);

    expect(screen.getByTestId("header-title").textContent).toBe("ai-chatbot");
    expect(document.body.textContent).not.toContain("/");
  });
});
