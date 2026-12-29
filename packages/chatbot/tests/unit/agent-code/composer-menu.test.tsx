/** @vitest-environment jsdom */
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  ComposerMenu,
  type ComposerMenuProps,
} from "@/components/code/composer-menu";

afterEach(() => cleanup());

const Harness: React.FC<Partial<ComposerMenuProps>> = (props) => {
  const [open, setOpen] = useState(false);
  return (
    <ComposerMenu
      skills={{
        skills: [{ name: "tdd", description: "Test first" }],
        selectedSkills: ["tdd"],
        onToggle: vi.fn(),
      }}
      open={open}
      onOpenChange={setOpen}
      {...props}
    />
  );
};

const attachments = { supportedFiles: ["img" as const], onFileChange: vi.fn() };
const openMenu = async () => {
  fireEvent.click(screen.getByLabelText("Message options"));
  await screen.findByRole("dialog", { name: "Message options" });
};
const isClosed = () =>
  waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Message options" })).toBeNull(),
  );

describe("ComposerMenu", () => {
  it("shows the current level and applies another one, never submitting the form", async () => {
    const onSelect = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Harness
          reasoning={{ level: "high", levels: ["off", "high", "xhigh"], onSelect }}
        />
      </form>,
    );
    await openMenu();

    const row = screen.getByRole("button", { name: /Reasoning effort/ });
    expect(row.textContent).toContain("high");
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "xhigh" }));

    expect(onSelect).toHaveBeenCalledWith("xhigh");
    expect(onSubmit).not.toHaveBeenCalled();
    await isClosed();
  });

  it("offers no reasoning when the model only supports off", async () => {
    render(
      <Harness
        attachments={attachments}
        reasoning={{ level: "off", levels: ["off"], onSelect: vi.fn() }}
      />,
    );
    await openMenu();
    expect(screen.getByText("Image")).toBeDefined();
    expect(screen.queryByText("Reasoning effort")).toBeNull();
  });

  it("locks the reasoning row while its level is unknown", async () => {
    render(
      <Harness
        reasoning={{ level: null, levels: ["off", "high"], onSelect: vi.fn() }}
      />,
    );
    await openMenu();
    expect(
      screen.getByRole("button", { name: /Reasoning effort/ }),
    ).toHaveProperty("disabled", true);
  });

  it("goes back one level or closes everything from a submenu", async () => {
    render(<Harness attachments={attachments} />);
    await openMenu();
    fireEvent.click(screen.getByRole("button", { name: /Skills and prompts/ }));
    expect(screen.queryByText("Image")).toBeNull();

    fireEvent.click(screen.getByLabelText("Back"));
    expect(screen.getByText("Image")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /Skills and prompts/ }));
    fireEvent.click(screen.getByLabelText("Close menu"));
    await isClosed();
  });

  it("opens straight on the skills when there is nothing else to offer", async () => {
    render(<Harness />);
    await openMenu();
    expect(screen.getByRole("tab", { name: "Skills" })).toBeDefined();
    expect(screen.queryByLabelText("Back")).toBeNull();
  });
});
