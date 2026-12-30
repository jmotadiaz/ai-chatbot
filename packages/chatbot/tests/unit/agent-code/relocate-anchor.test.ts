import { describe, expect, it } from "vitest";
import { relocateCommentAnchor } from "@/lib/features/code/comment-threads/relocate-anchor";

function anchor(
  startLine: number,
  endLine: number,
  excerpt: string,
) {
  return { startLine, endLine, excerpt };
}

describe("relocateCommentAnchor", () => {
  it("keeps the original position without movedFrom when lines still match", () => {
    const content = ["const a = 1;", "const b = 2;", "const c = 3;"].join("\n");

    expect(relocateCommentAnchor(anchor(2, 2, "const b = 2;"), content)).toEqual({
      status: "anchored",
      startLine: 2,
      endLine: 2,
    });
  });

  it("matches a multi-line excerpt at its original range", () => {
    const content = ["function a() {", "  return 1;", "}", ""].join("\n");

    expect(
      relocateCommentAnchor(anchor(1, 3, "function a() {\n  return 1;\n}"), content),
    ).toEqual({ status: "anchored", startLine: 1, endLine: 3 });
  });

  it("relocates an exact match to its new line with movedFrom", () => {
    const content = [
      "// header",
      "import x from 'x';",
      "",
      "export function a() {",
      "  return 1;",
      "}",
    ].join("\n");

    expect(
      relocateCommentAnchor(
        anchor(2, 3, "export function a() {\n  return 1;"),
        content,
      ),
    ).toEqual({
      status: "anchored",
      startLine: 4,
      endLine: 5,
      movedFrom: 2,
    });
  });

  it("picks the closest match (ties go to the smaller line) when several match", () => {
    const content = [
      "const value = 1;",
      "// gap",
      "const value = 1;",
      "// gap",
      "const value = 1;",
    ].join("\n");

    // Original line 4 was shifted; lines 1, 3 and 5 match; line 3 is closest.
    expect(relocateCommentAnchor(anchor(4, 4, "const value = 1;"), content)).toEqual({
      status: "anchored",
      startLine: 3,
      endLine: 3,
      movedFrom: 4,
    });

    // Tie between line 1 and line 3 for an original line 2: smaller wins.
    expect(relocateCommentAnchor(anchor(2, 2, "const value = 1;"), content)).toEqual({
      status: "anchored",
      startLine: 1,
      endLine: 1,
      movedFrom: 2,
    });
  });

  it.each([
    ["closing brace", "}"],
    ["opening brace", "{"],
    ["call terminator", ");"],
    ["empty line", ""],
    ["short line with whitespace", "  }  "],
  ])(
    "does not relocate a trivial single-line %s fragment",
    (_name, excerpt) => {
      const content = ["if (a) {", "  run();", "}", "if (b) {", "  run();", "}"].join(
        "\n",
      );

      // Line 1 is "if (a) {" so the original location does not match.
      expect(relocateCommentAnchor(anchor(1, 1, excerpt), content)).toEqual({
        status: "outdated",
      });
    },
  );

  it("keeps a trivial single-line fragment when it still matches its original line", () => {
    const content = "if (a) {\n  run();\n}";
    expect(relocateCommentAnchor(anchor(3, 3, "}"), content)).toEqual({
      status: "anchored",
      startLine: 3,
      endLine: 3,
    });
  });

  it("matches through indentation changes by trimming each line", () => {
    const content = [
      "export function run() {",
      "  if (ready) {",
      "    const value = compute();",
      "    return value;",
      "  }",
      "}",
    ].join("\n");

    expect(
      relocateCommentAnchor(
        anchor(1, 2, "const value = compute();\nreturn value;"),
        content,
      ),
    ).toEqual({
      status: "anchored",
      startLine: 3,
      endLine: 4,
      movedFrom: 1,
    });
  });

  it("keeps internal spacing when comparing trimmed lines", () => {
    const content = ["  const a  =  1;  "].join("\n");
    expect(
      relocateCommentAnchor(anchor(4, 4, "const a  =  1;"), content),
    ).toEqual({
      status: "anchored",
      startLine: 1,
      endLine: 1,
      movedFrom: 4,
    });
    expect(
      relocateCommentAnchor(anchor(4, 4, "const a = 1;"), content),
    ).toEqual({ status: "outdated" });
  });

  it("normalizes CRLF in both the excerpt and the file content", () => {
    const content = "function a() {\r\n  return 1;\r\n}\r\n";
    expect(
      relocateCommentAnchor(
        anchor(1, 2, "function a() {\n  return 1;"),
        content,
      ),
    ).toEqual({ status: "anchored", startLine: 1, endLine: 2 });

    expect(
      relocateCommentAnchor(
        anchor(5, 6, "function a() {\r\n  return 1;"),
        "// shifted\n// lines\n\nfunction a() {\n  return 1;\n}",
      ),
    ).toEqual({
      status: "anchored",
      startLine: 4,
      endLine: 5,
      movedFrom: 5,
    });
  });

  it("treats a trailing newline in the excerpt as terminating, not a line", () => {
    const content = "const a = 1;\nconst b = 2;";
    expect(relocateCommentAnchor(anchor(1, 1, "const a = 1;\n"), content)).toEqual({
      status: "anchored",
      startLine: 1,
      endLine: 1,
    });
  });

  it("returns outdated when the file is missing or unreadable (null)", () => {
    expect(
      relocateCommentAnchor(anchor(1, 1, "const a = 1;"), null),
    ).toEqual({ status: "outdated" });
  });

  it("returns outdated when the excerpt cannot be found", () => {
    const content = "only this line";
    expect(
      relocateCommentAnchor(anchor(1, 2, "const gone = true;"), content),
    ).toEqual({ status: "outdated" });
  });

  it("relocates multi-line fragments that include a trivial line", () => {
    const content = ["function a() {", "  return 1;", "}", "function b() {", "  return 2;", "}"].join(
      "\n",
    );

    expect(
      relocateCommentAnchor(anchor(1, 2, "function b() {\n  return 2;"), content),
    ).toEqual({
      status: "anchored",
      startLine: 4,
      endLine: 5,
      movedFrom: 1,
    });
  });

  it("accepts a full CommentAnchor shape", () => {
    const content = "const a = 1;";
    expect(
      relocateCommentAnchor(
        {
          kind: "file",
          path: "src/a.ts",
          startLine: 1,
          endLine: 1,
          excerpt: "const a = 1;",
        },
        content,
      ),
    ).toEqual({ status: "anchored", startLine: 1, endLine: 1 });
  });
});
