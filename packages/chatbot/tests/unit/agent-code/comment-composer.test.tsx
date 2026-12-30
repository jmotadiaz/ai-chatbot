/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CommentComposer,
  computeCommentPopupPosition,
} from "@/components/code/file-browser/comment-composer";

afterEach(cleanup);

describe("computeCommentPopupPosition", () => {
  it("hangs bottom-left off the anchor's right edge by default", () => {
    const pos = computeCommentPopupPosition({
      anchorRect: { top: 100, bottom: 124, left: 780, right: 804 },
      popupHeight: 200,
      viewportWidth: 1280,
      viewportHeight: 800,
      align: "bottom-left",
      preferredWidth: 360,
    });

    expect(pos).toEqual({
      top: 132,
      left: 444,
      width: 360,
    });
  });

  it("hangs bottom-right off the anchor's left edge when requested", () => {
    const pos = computeCommentPopupPosition({
      anchorRect: { top: 100, bottom: 124, left: 24, right: 64 },
      popupHeight: 200,
      viewportWidth: 1280,
      viewportHeight: 800,
      align: "bottom-right",
      preferredWidth: 360,
    });

    expect(pos).toEqual({
      top: 132,
      left: 24,
      width: 360,
    });
  });

  it("clamps horizontally inside the viewport", () => {
    const leftClamped = computeCommentPopupPosition({
      anchorRect: { top: 100, bottom: 124, left: 20, right: 44 },
      popupHeight: 200,
      viewportWidth: 1280,
      viewportHeight: 800,
      align: "bottom-left",
      preferredWidth: 360,
    });
    expect(leftClamped.left).toBe(8);

    const rightClamped = computeCommentPopupPosition({
      anchorRect: { top: 100, bottom: 124, left: 1200, right: 1260 },
      popupHeight: 200,
      viewportWidth: 1280,
      viewportHeight: 800,
      align: "bottom-right",
      preferredWidth: 360,
    });
    expect(rightClamped.left).toBe(1280 - 360 - 8);
  });

  it("flips above the anchor when there is not enough space below", () => {
    const pos = computeCommentPopupPosition({
      anchorRect: { top: 680, bottom: 704, left: 780, right: 804 },
      popupHeight: 200,
      viewportWidth: 1280,
      viewportHeight: 800,
      align: "bottom-left",
      preferredWidth: 360,
    });

    expect(pos.top).toBe(472);
  });
});

describe("CommentComposer", () => {
  it("portals the dialog to document.body and submits trimmed text", () => {
    const onSave = vi.fn();
    const view = render(
      <div data-testid="host">
        <CommentComposer
          lineNumber={4}
          contextLabel="Markdown preview"
          sourceText="const x = 1;"
          onSave={onSave}
          onRemove={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>,
    );

    const dialog = view.getByRole("dialog", { name: "New comment" });
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(view.getByTestId("host").contains(dialog)).toBe(false);

    const submit = view.getByRole("button", { name: "Add to message" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    const textarea = view.getByPlaceholderText("Leave a comment…");
    fireEvent.change(textarea, { target: { value: "  tighten this  " } });
    fireEvent.click(submit);

    expect(onSave).toHaveBeenCalledWith("tighten this");
  });

  it("shows Edit, Update and Delete controls for an existing comment", () => {
    const onRemove = vi.fn();
    const view = render(
      <CommentComposer
        lineNumber={2}
        existing={{
          id: "c-1",
          file: "docs/a.md",
          startLine: 2,
          endLine: 2,
          lineText: "old line",
          text: "existing note",
          createdAt: 1,
        }}
        onSave={vi.fn()}
        onRemove={onRemove}
        onCancel={vi.fn()}
      />,
    );

    expect(view.getByRole("dialog", { name: "Edit comment" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Update" })).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Delete comment" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("submits with Cmd/Ctrl+Enter and closes on Escape or backdrop click", () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    const view = render(
      <CommentComposer
        lineNumber={1}
        onSave={onSave}
        onRemove={vi.fn()}
        onCancel={onCancel}
      />,
    );

    const textarea = view.getByPlaceholderText("Leave a comment…");
    fireEvent.change(textarea, { target: { value: "ship it" } });
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    expect(onSave).toHaveBeenCalledWith("ship it");

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(view.getByTestId("backdrop"));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("renders as a bottom sheet at 820px and a popover above 820px", () => {
    const setWidth = (width: number) => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: width,
      });
    };

    try {
      setWidth(820);
      const mobile = render(
        <CommentComposer
          lineNumber={1}
          onSave={vi.fn()}
          onRemove={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      const mobileDialog = mobile.getByRole("dialog", { name: "New comment" });
      expect(mobileDialog.getAttribute("data-layout")).toBe("sheet");
      expect(mobileDialog.className).toContain("max-[820px]:inset-x-0");
      expect(mobileDialog.className).toContain("max-[820px]:bottom-0");
      cleanup();

      setWidth(821);
      const desktop = render(
        <CommentComposer
          lineNumber={1}
          onSave={vi.fn()}
          onRemove={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      const desktopDialog = desktop.getByRole("dialog", { name: "New comment" });
      expect(desktopDialog.getAttribute("data-layout")).toBe("popover");
    } finally {
      setWidth(1024);
    }
  });

  it("does not leak portal events into parent React handlers", () => {
    const parentClick = vi.fn();
    const parentDoubleClick = vi.fn();
    const parentKeyDown = vi.fn();

    const view = render(
      <div
        onClick={parentClick}
        onDoubleClick={parentDoubleClick}
        onKeyDown={parentKeyDown}
      >
        <CommentComposer
          lineNumber={1}
          onSave={vi.fn()}
          onRemove={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>,
    );

    const dialog = view.getByRole("dialog");
    fireEvent.click(dialog);
    fireEvent.doubleClick(dialog);
    fireEvent.keyDown(dialog, { key: " " });

    expect(parentClick).not.toHaveBeenCalled();
    expect(parentDoubleClick).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();
  });
});
