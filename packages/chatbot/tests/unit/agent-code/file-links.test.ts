import { describe, it, expect } from "vitest";
import {
  breadcrumbsForLocation,
  diffViewHref,
  dirViewHref,
  fileBrowserLocationHref,
  fileBrowserLocationSearch,
  fileViewHref,
  isSafeRelativePath,
  parseFileBrowserLocation,
  artifactViewHref,
  parseArtifactHref,
  parseFileReferenceHref,
  resolveNoteLink,
} from "@/lib/features/code/file-browser/file-links";

describe("isSafeRelativePath", () => {
  it("accepts plain relative paths", () => {
    expect(isSafeRelativePath("src/lib/utils.ts")).toBe(true);
    expect(isSafeRelativePath("README.md")).toBe(true);
    expect(isSafeRelativePath("a b/c d.txt")).toBe(true);
  });

  it("rejects traversal, absolute, and malformed paths", () => {
    expect(isSafeRelativePath("")).toBe(false);
    expect(isSafeRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeRelativePath("../secret")).toBe(false);
    expect(isSafeRelativePath("src/../../x")).toBe(false);
    expect(isSafeRelativePath("src//x")).toBe(false);
    expect(isSafeRelativePath("dir/")).toBe(false);
    expect(isSafeRelativePath("a\\b")).toBe(false);
    expect(isSafeRelativePath("./x")).toBe(false);
  });
});

describe("view hrefs", () => {
  it("builds diff-view deep links", () => {
    expect(diffViewHref("my proj", "s1", "src/a.ts")).toBe(
      "/agent/code/my%20proj/s1/files?scope=uncommitted&file=src%2Fa.ts",
    );
  });

  it("builds file-view deep links with an optional anchor line", () => {
    expect(fileViewHref("p", "s1", "src/a.ts")).toBe(
      "/agent/code/p/s1/files?scope=tree&file=src%2Fa.ts",
    );
    expect(fileViewHref("p", "s1", "src/a.ts", 42)).toBe(
      "/agent/code/p/s1/files?scope=tree&file=src%2Fa.ts&line=42",
    );
    expect(fileViewHref("p", "s1", "src/a.ts", 0)).toBe(
      "/agent/code/p/s1/files?scope=tree&file=src%2Fa.ts",
    );
  });
});

describe("resolveNoteLink", () => {
  const FROM_PROJECT_NOTE = "proyectos/Foo/Foo.md";
  const FROM_ISSUE_NOTE = "proyectos/Foo/issues/foo-arch.md";
  const FROM_ROOT_NOTE = "home.md";

  it("resolves relative note links against the container's directory", () => {
    expect(resolveNoteLink("../../personas/Chus.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "navigate",
      path: "personas/Chus.md",
    });
    expect(resolveNoteLink("issues/foo-arch.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "navigate",
      path: "proyectos/Foo/issues/foo-arch.md",
    });
  });

  it("resolves same-directory links from a root-level note", () => {
    expect(resolveNoteLink("inbox.md", FROM_ROOT_NOTE)).toEqual({
      kind: "navigate",
      path: "inbox.md",
    });
  });

  it("decodes percent-escaped paths", () => {
    expect(
      resolveNoteLink("../../../personas/Miguel%20Lopez.md", FROM_ISSUE_NOTE),
    ).toEqual({ kind: "navigate", path: "personas/Miguel Lopez.md" });
  });

  it("normalizes redundant segments", () => {
    expect(resolveNoteLink("./personas/./Chus.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "navigate",
      path: "proyectos/Foo/personas/Chus.md",
    });
    expect(resolveNoteLink("personas/../personas/Chus.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "navigate",
      path: "proyectos/Foo/personas/Chus.md",
    });
  });

  it("drops the fragment and navigates to the top of the target", () => {
    expect(resolveNoteLink("issues/foo-arch.md#contexto", FROM_PROJECT_NOTE)).toEqual({
      kind: "navigate",
      path: "proyectos/Foo/issues/foo-arch.md",
    });
  });

  it("classifies external links and fragments as other", () => {
    expect(resolveNoteLink("https://example.com", FROM_PROJECT_NOTE)).toEqual({
      kind: "other",
    });
    expect(resolveNoteLink("mailto:x@y.z", FROM_PROJECT_NOTE)).toEqual({
      kind: "other",
    });
    expect(resolveNoteLink("//example.com/a.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "other",
    });
    expect(resolveNoteLink("#seccion", FROM_PROJECT_NOTE)).toEqual({
      kind: "other",
    });
    expect(resolveNoteLink("logo.png", FROM_PROJECT_NOTE)).toEqual({
      kind: "other",
    });
    expect(resolveNoteLink("issues", FROM_PROJECT_NOTE)).toEqual({
      kind: "other",
    });
  });

  it("classifies escapes and malformed paths as unsafe", () => {
    expect(resolveNoteLink("../../../outside.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "unsafe",
    });
    expect(resolveNoteLink("../../../personas/Chus.md", FROM_ROOT_NOTE)).toEqual({
      kind: "unsafe",
    });
    expect(resolveNoteLink("/etc/passwd", FROM_PROJECT_NOTE)).toEqual({
      kind: "unsafe",
    });
    expect(resolveNoteLink("a\\b.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "unsafe",
    });
    expect(resolveNoteLink("src/%zz.md", FROM_PROJECT_NOTE)).toEqual({
      kind: "unsafe",
    });
  });

  it("does not navigate without a container file", () => {
    expect(resolveNoteLink("personas/Chus.md", null)).toEqual({ kind: "other" });
  });
});

describe("parseFileBrowserLocation", () => {
  it("defaults to the uncommitted root", () => {
    expect(parseFileBrowserLocation({})).toEqual({
      scope: "uncommitted",
      dir: "",
      file: null,
    });
  });

  it("parses tree folders and files, deriving dir from the file", () => {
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
        dir: "docs",
        file: "src/lib/utils.ts",
      }),
    ).toEqual({
      scope: "tree",
      dir: "src/lib",
      file: "src/lib/utils.ts",
    });
    expect(
      parseFileBrowserLocation({ scope: "tree", file: "README.md" }),
    ).toEqual({
      scope: "tree",
      dir: "",
      file: "README.md",
    });
  });

  it("parses an optional positive integer line for an open file", () => {
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        file: "src/a.ts",
        line: "42",
      }),
    ).toEqual({
      scope: "tree",
      dir: "src",
      file: "src/a.ts",
      line: 42,
    });
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        file: "src/a.ts",
        line: "0",
      }),
    ).toEqual({ scope: "tree", dir: "src", file: "src/a.ts" });
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        file: "src/a.ts",
        line: "1.5",
      }),
    ).toEqual({ scope: "tree", dir: "src", file: "src/a.ts" });
    expect(
      parseFileBrowserLocation({ scope: "tree", line: "42" }),
    ).toEqual({ scope: "tree", dir: "", file: null });
  });

  it("ignores dir in uncommitted scope", () => {
    expect(
      parseFileBrowserLocation({
        scope: "uncommitted",
        dir: "src/lib",
        file: "src/a.ts",
      }),
    ).toEqual({
      scope: "uncommitted",
      dir: "",
      file: "src/a.ts",
    });
  });

  it("degrades invalid params and traversal attempts to safe roots", () => {
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        dir: "../secret",
        file: "../etc/passwd",
      }),
    ).toEqual({ scope: "tree", dir: "", file: null });
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        file: "src\\a.ts",
      }),
    ).toEqual({ scope: "tree", dir: "", file: null });
    expect(
      parseFileBrowserLocation({
        scope: "tree",
        dir: "src/\0",
      }),
    ).toEqual({ scope: "tree", dir: "", file: null });
    expect(parseFileBrowserLocation({ scope: "bogus" })).toEqual({
      scope: "uncommitted",
      dir: "",
      file: null,
    });
  });

  it("ignores array-valued and repeated params", () => {
    expect(
      parseFileBrowserLocation({
        scope: ["tree"],
        dir: ["src"],
        file: ["a.md"],
      }),
    ).toEqual({ scope: "uncommitted", dir: "", file: null });
  });
});

describe("canonical File Browser URLs", () => {
  it("omits dir when a file is open in tree scope", () => {
    expect(
      fileBrowserLocationHref("p", "s1", {
        scope: "tree",
        dir: "docs",
        file: "src/lib/a.ts",
      }),
    ).toBe("/agent/code/p/s1/files?scope=tree&file=src%2Flib%2Fa.ts");
    expect(fileBrowserLocationSearch({
      scope: "tree",
      dir: "ignored",
      file: "src/lib/a.ts",
    })).toBe("scope=tree&file=src%2Flib%2Fa.ts");
  });

  it("encodes folder views and omits dir in uncommitted scope", () => {
    expect(dirViewHref("p", "s1", "")).toBe(
      "/agent/code/p/s1/files?scope=tree",
    );
    expect(dirViewHref("p", "s1", "src/lib")).toBe(
      "/agent/code/p/s1/files?scope=tree&dir=src%2Flib",
    );
    expect(
      fileBrowserLocationHref("p", "s1", {
        scope: "uncommitted",
        dir: "src",
        file: null,
      }),
    ).toBe("/agent/code/p/s1/files?scope=uncommitted");
  });

  it("round-trips canonical hrefs through parseFileBrowserLocation", () => {
    const locations = [
      { scope: "uncommitted" as const, dir: "", file: null },
      { scope: "uncommitted" as const, dir: "", file: "src/a.ts" },
      { scope: "tree" as const, dir: "", file: null },
      { scope: "tree" as const, dir: "src/lib", file: null },
      { scope: "tree" as const, dir: "src/lib", file: "src/lib/a.ts" },
      { scope: "tree" as const, dir: "src", file: "src/a.ts", line: 12 },
    ];
    for (const location of locations) {
      const href = fileBrowserLocationHref("p", "s1", location);
      const search = new URL(href, "http://localhost").searchParams;
      expect(parseFileBrowserLocation(Object.fromEntries(search.entries()))).toEqual(
        location,
      );
    }
  });

  it("derives breadcrumbs from the effective directory", () => {
    expect(
      breadcrumbsForLocation("project", "s1", {
        scope: "tree",
        dir: "src/lib",
        file: "src/lib/utils.ts",
      }),
    ).toEqual([
      {
        label: "project",
        href: "/agent/code/project/s1/files?scope=tree",
      },
      {
        label: "src",
        href: "/agent/code/project/s1/files?scope=tree&dir=src",
      },
      {
        label: "lib",
        href: "/agent/code/project/s1/files?scope=tree&dir=src%2Flib",
      },
    ]);
    expect(
      breadcrumbsForLocation("project", "s1", {
        scope: "uncommitted",
        dir: "src",
        file: "src/a.ts",
      }),
    ).toEqual([
      {
        label: "project",
        href: "/agent/code/project/s1/files?scope=tree",
      },
    ]);
  });
});

describe("parseFileReferenceHref", () => {
  it("parses file: references", () => {
    expect(parseFileReferenceHref("file:src/a.ts")).toBe("src/a.ts");
  });

  it("parses file:// references", () => {
    expect(parseFileReferenceHref("file://src/a.ts")).toBe("src/a.ts");
  });

  it("drops a trailing line suffix", () => {
    expect(parseFileReferenceHref("file:src/a.ts:42")).toBe("src/a.ts");
    expect(parseFileReferenceHref("file:src/a.ts:42-50")).toBe("src/a.ts");
  });

  it("decodes percent-encoded paths", () => {
    expect(parseFileReferenceHref("file:src/a%20b.ts")).toBe("src/a b.ts");
  });

  it("rejects non-file links and unsafe paths", () => {
    expect(parseFileReferenceHref(undefined)).toBeNull();
    expect(parseFileReferenceHref("https://example.com")).toBeNull();
    expect(parseFileReferenceHref("file:../outside.ts")).toBeNull();
    expect(parseFileReferenceHref("file:///etc/passwd")).toBeNull();
    expect(parseFileReferenceHref("file:src/%zz.ts")).toBeNull();
  });
});

describe("artifactViewHref", () => {
  it("builds artifact-view deep links", () => {
    expect(artifactViewHref("p", "s1", "diagram")).toBe(
      "/agent/code/p/s1/artifacts/diagram",
    );
  });
});

describe("parseArtifactHref", () => {
  it("accepts a plain artifact path", () => {
    expect(parseArtifactHref("/agent/code/proj/s1/artifacts/diagram")).toBe("diagram");
  });

  it("accepts an absolute same-origin URL", () => {
    expect(
      parseArtifactHref("http://localhost:3000/agent/code/proj/s1/artifacts/diagram"),
    ).toBe("diagram");
  });

  it("rejects non-artifact paths", () => {
    expect(parseArtifactHref("/agent/code/proj/s1/files")).toBeNull();
    expect(parseArtifactHref("https://example.com")).toBeNull();
    expect(parseArtifactHref(undefined)).toBeNull();
  });

  it("rejects unsafe segments", () => {
    expect(parseArtifactHref("/agent/code/../s1/artifacts/diagram")).toBeNull();
    expect(parseArtifactHref("/agent/code/proj/s1/artifacts/a%2fb")).toBeNull();
  });

  it("rejects unknown schemes", () => {
    expect(parseArtifactHref("ftp://example.com/agent/code/p/s/artifacts/x")).toBeNull();
  });
});
