/** @vitest-environment jsdom */
import { describe, it, expect } from "vitest";
import {
  breadcrumbsForLocation,
  diffViewHref,
  dirViewHref,
  fileBrowserLocationHref,
  fileBrowserLocationSearch,
  fileBrowserSearchNeedsCanonicalization,
  fileViewHref,
  parseFileBrowserLocation,
} from "@/lib/features/code/file-browser/file-links";

describe("parseFileBrowserLocation (URL is the source of truth)", () => {
  it("defaults to the uncommitted list", () => {
    const location = parseFileBrowserLocation({});
    expect(location).toEqual({
      scope: "uncommitted",
      dir: "",
      file: null,
    });
  });

  it("opens the diff view for an uncommitted file and ignores dir", () => {
    const location = parseFileBrowserLocation({
      scope: "uncommitted",
      dir: "src",
      file: "src/a.ts",
    });
    expect(location).toEqual({
      scope: "uncommitted",
      dir: "",
      file: "src/a.ts",
    });
  });

  it("opens a tree file with dir derived from its dirname even if dir is present", () => {
    const location = parseFileBrowserLocation({
      scope: "tree",
      dir: "docs",
      file: "src/lib/utils.ts",
    });
    expect(location).toEqual({
      scope: "tree",
      dir: "src/lib",
      file: "src/lib/utils.ts",
    });
    expect(
      breadcrumbsForLocation("project", "s1", location).map((c) => c.label),
    ).toEqual(["project", "src", "lib"]);
  });

  it("keeps a root-level tree file's dir empty", () => {
    const location = parseFileBrowserLocation({
      scope: "tree",
      file: "README.md",
    });
    expect(location.dir).toBe("");
    expect(
      breadcrumbsForLocation("project", "s1", location).map((c) => c.label),
    ).toEqual(["project"]);
  });

  it("canonicalizes tree dirs and rejects contradictory or unsafe params", () => {
    expect(
      parseFileBrowserLocation({ scope: "tree", dir: "src/lib" }),
    ).toEqual({
      scope: "tree",
      dir: "src/lib",
      file: null,
    });
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        dir: "../etc",
        file: "../../secret",
      }),
    ).toEqual({ scope: "tree", dir: "", file: null });
  });
});

describe("fileBrowserSearchNeedsCanonicalization", () => {
  const needs = (search: string) =>
    fileBrowserSearchNeedsCanonicalization(new URLSearchParams(search));

  it("ignores valid params in a different order and the bare default", () => {
    expect(needs("")).toBe(false);
    expect(needs("scope=uncommitted")).toBe(false);
    expect(needs("file=a.md&scope=tree")).toBe(false);
    expect(needs("dir=src/lib&scope=tree")).toBe(false);
    expect(needs("scope=tree&file=docs/guide/intro.md")).toBe(false);
    expect(needs("scope=tree&file=docs%2Fguide%2Fintro.md")).toBe(false);
  });

  it("detects invalid, redundant, contradictory and unknown params", () => {
    expect(needs("scope=bogus")).toBe(true);
    expect(needs("scope=tree&file=../secret")).toBe(true);
    expect(needs("scope=tree&dir=../secret")).toBe(true);
    expect(needs("scope=uncommitted&dir=src")).toBe(true);
    expect(needs("scope=tree&dir=other&file=a.md")).toBe(true);
    expect(needs("scope=tree&dir=src&file=src/a.md")).toBe(true);
    expect(needs("scope=tree&scope=uncommitted")).toBe(true);
    expect(needs("scope=tree&unknown=1")).toBe(true);
  });
});

describe("canonical href ordering and round-trips", () => {
  it("navigates directories, files, and scopes with canonical URLs", () => {
    expect(dirViewHref("p", "s1", "src")).toBe(
      "/agent/code/p/s1/files?scope=tree&dir=src",
    );
    expect(fileViewHref("p", "s1", "src/a.ts")).toBe(
      "/agent/code/p/s1/files?scope=tree&file=src%2Fa.ts",
    );
    expect(diffViewHref("p", "s1", "src/a.ts")).toBe(
      "/agent/code/p/s1/files?scope=uncommitted&file=src%2Fa.ts",
    );
    expect(
      fileBrowserLocationHref("p", "s1", {
        scope: "tree",
        dir: "src",
        file: "src/a.ts",
      }),
    ).toBe("/agent/code/p/s1/files?scope=tree&file=src%2Fa.ts");
  });

  it("round-trips href -> searchParams -> parse -> href without drift", () => {
    const initial = [
      {
        scope: "tree" as const,
        dir: "src/lib",
        file: "src/lib/a.ts",
      },
      { scope: "tree" as const, dir: "src/lib", file: null },
      { scope: "tree" as const, dir: "", file: null },
      { scope: "uncommitted" as const, dir: "", file: "src/a.ts" },
      { scope: "uncommitted" as const, dir: "", file: null },
    ];
    for (const location of initial) {
      const href = fileBrowserLocationHref("p", "s1", location);
      const parsed = parseFileBrowserLocation(
        Object.fromEntries(new URL(href, "http://localhost").searchParams.entries()),
      );
      expect(fileBrowserLocationSearch(parsed)).toBe(
        fileBrowserLocationSearch(location),
      );
      expect(fileBrowserLocationHref("p", "s1", parsed)).toBe(href);
    }
  });
});
