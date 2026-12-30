import { describe, expect, it } from "vitest";
import {
  excerptFromPendingComment,
  MAX_OUTGOING_EXCERPT_CHARS,
  MAX_OUTGOING_EXCERPT_LINES,
  toOutgoingComments,
} from "@/lib/features/code/pending-comments/outgoing";
import type { PendingComment } from "@/lib/features/code/pending-comments/types";

const fileComment: PendingComment = {
  id: "c1",
  file: "src/a.ts",
  startLine: 3,
  endLine: 4,
  lineText: "const a = 1;\nconst b = 2;",
  text: "why two lines?",
  createdAt: 1,
};

const responseComment: PendingComment = {
  id: "c2",
  kind: "response",
  messageId: "a1",
  turnNumber: 2,
  startLine: 5,
  endLine: 5,
  lineText: "answer line",
  text: "clarify",
  createdAt: 2,
};

describe("toOutgoingComments", () => {
  it("maps new file and response drafts to structured anchors", () => {
    expect(toOutgoingComments([fileComment, responseComment])).toEqual([
      {
        anchor: {
          kind: "file",
          path: "src/a.ts",
          startLine: 3,
          endLine: 4,
          excerpt: "const a = 1;\nconst b = 2;",
        },
        text: "why two lines?",
      },
      {
        anchor: {
          kind: "response",
          messageId: "a1",
          startLine: 5,
          endLine: 5,
          excerpt: "answer line",
        },
        text: "clarify",
      },
    ]);
  });

  it("maps replies to threadId regardless of their stored anchor", () => {
    expect(
      toOutgoingComments([
        { ...fileComment, threadId: "t1", text: "reply from file" },
        { ...responseComment, id: "c3", threadId: "t2", text: "reply from response" },
      ]),
    ).toEqual([
      { threadId: "t1", text: "reply from file" },
      { threadId: "t2", text: "reply from response" },
    ]);
  });

  it("caps oversized excerpts by lines and characters", () => {
    const manyLines = {
      ...fileComment,
      lineText: Array.from(
        { length: MAX_OUTGOING_EXCERPT_LINES + 10 },
        (_, index) => `line ${index + 1}`,
      ).join("\n"),
    };
    expect(excerptFromPendingComment(manyLines).split("\n")).toHaveLength(
      MAX_OUTGOING_EXCERPT_LINES,
    );

    const hugeLine = {
      ...fileComment,
      lineText: "x".repeat(MAX_OUTGOING_EXCERPT_CHARS + 50),
    };
    expect(excerptFromPendingComment(hugeLine)).toHaveLength(
      MAX_OUTGOING_EXCERPT_CHARS,
    );
  });
});
