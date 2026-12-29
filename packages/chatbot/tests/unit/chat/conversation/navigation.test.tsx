/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatNavigation } from "@/components/chat/navigation";

afterEach(() => {
  cleanup();
});

const handlers = () => ({
  scrollToPrev: vi.fn(),
  scrollToNext: vi.fn(),
  scrollToTop: vi.fn(),
  scrollToBottom: vi.fn(),
});

const button = (label: string) =>
  screen.getByLabelText(label) as HTMLButtonElement;

describe("ChatNavigation", () => {
  it("always renders the four controls, disabled, when none applies", () => {
    render(
      <ChatNavigation
        showPrev={false}
        showNext={false}
        showTop={false}
        showBottom={false}
        {...handlers()}
      />,
    );

    for (const label of [
      "Scroll to top",
      "Previous message",
      "Next message",
      "Scroll to bottom",
    ]) {
      expect(button(label).disabled).toBe(true);
    }
    expect(screen.getAllByRole("button")).toHaveLength(4);
  });

  it("docks to the right, beside the text column on wide screens", () => {
    render(
      <ChatNavigation
        showPrev={false}
        showNext={false}
        showTop={false}
        showBottom={false}
        {...handlers()}
      />,
    );

    const wrapper = screen.getByTestId("chat-navigation-wrapper");
    expect(wrapper.className).toContain("right-3");
    expect(wrapper.className).toContain(
      "lg:right-[max(1rem,calc(50%-29.5rem))]",
    );
    expect(wrapper.className).not.toContain("left-3");
  });

  it("enables only the applicable controls and wires their clicks", () => {
    const onScrollToPrev = handlers();

    render(
      <ChatNavigation
        showPrev
        showNext={false}
        showTop={false}
        showBottom
        {...onScrollToPrev}
      />,
    );

    expect(button("Previous message").disabled).toBe(false);
    expect(button("Scroll to bottom").disabled).toBe(false);
    expect(button("Scroll to top").disabled).toBe(true);
    expect(button("Next message").disabled).toBe(true);

    fireEvent.click(button("Previous message"));
    expect(onScrollToPrev.scrollToPrev).toHaveBeenCalledTimes(1);
  });
});
