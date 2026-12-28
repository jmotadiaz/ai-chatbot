/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { FileBrowserView } from "@/components/code/file-browser/file-browser-view";
import { PendingCommentsProvider } from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import type { FileBrowserLocation } from "@/lib/features/code/file-browser/file-links";

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigation.replace, push: navigation.push }),
  useSearchParams: () => navigation.searchParams,
}));

vi.mock("@/components/code/file-browser/file-code-view", () => ({
  FileCodeView: () => null,
}));

vi.mock("@/components/code/file-browser/diff-code-view", () => ({
  DiffCodeView: () => null,
}));

vi.mock("@/lib/features/code/file-browser/file-browser-fetchers", () => ({
  fetchChanges: () => new Promise(() => {}),
  fetchDir: () => new Promise(() => {}),
  fetchFile: () => new Promise(() => {}),
}));

beforeEach(() => {
  navigation.replace.mockClear();
  navigation.push.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderView(
  search: string,
  initialLocation?: FileBrowserLocation,
) {
  navigation.searchParams = new URLSearchParams(search);
  return render(
    <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
      <PendingCommentsProvider sessionId="s1">
        <FileBrowserView initialLocation={initialLocation} />
      </PendingCommentsProvider>
    </CodingAgentSessionIdsProvider>,
  );
}

describe("FileBrowserView URL canonicalization", () => {
  it("does not replace the URL for valid reordered params", () => {
    renderView("file=a.md&scope=tree");

    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("does not replace the bare /files default", () => {
    renderView("");

    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("replaces once when dir is supplied alongside file in tree scope", async () => {
    renderView("scope=tree&dir=other&file=a.md");

    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        "/agent/code/proj/s1/files?scope=tree&file=a.md",
      ),
    );
    expect(navigation.replace).toHaveBeenCalledTimes(1);
  });

  it("replaces once when path params are invalid", async () => {
    renderView("scope=tree&file=../secret");

    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        "/agent/code/proj/s1/files?scope=tree",
      ),
    );
    expect(navigation.replace).toHaveBeenCalledTimes(1);
  });

  it("uses the server location consistently while search params are empty", () => {
    const { getByRole } = renderView("", {
      scope: "tree",
      dir: "src",
      file: null,
    });

    expect(getByRole("tab", { name: "All files" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(navigation.replace).not.toHaveBeenCalled();
  });
});
