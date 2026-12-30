import { describe, expect, it } from "vitest";
import type { Message } from "@ag-ui/client";
import { projectTranscript } from "@/lib/features/code/transcript-projector";
import {
  findOrphanedResponseComment,
  responseTurnNumberForMessage,
} from "@/lib/features/code/response-comments";
import type { PendingComment } from "@/lib/features/code/pending-comments/types";

function userMsg(id: string, content = "hi"): Message {
  return { id, role: "user", content } as Message;
}
function assistantMsg(id: string, content = ""): Message {
  return { id, role: "assistant", content } as Message;
}

const baseResponseComment: PendingComment = {
  id: "c1",
  kind: "response",
  messageId: "a1",
  turnNumber: 1,
  startLine: 1,
  endLine: 1,
  lineText: "answer",
  text: "check this",
  createdAt: 1,
};

describe("findOrphanedResponseComment with Message Edit", () => {
  const projection = projectTranscript({
    messages: [
      userMsg("u1", "one"),
      assistantMsg("a1", "answer one"),
      userMsg("u2", "two"),
      assistantMsg("a2", "answer two"),
    ],
    isRunning: false,
  });

  it("checks pending response comments against the surviving prefix only", () => {
    expect(
      findOrphanedResponseComment(
        projection,
        [{ ...baseResponseComment, messageId: "a1" }],
        "u2",
      ),
    ).toBeUndefined();
    expect(
      findOrphanedResponseComment(
        projection,
        [{ ...baseResponseComment, messageId: "a2" }],
        "u2",
      ),
    ).toBeDefined();
  });

  it("ignores pending replies (threadId) because the Worker validates the thread", () => {
    expect(
      findOrphanedResponseComment(
        projection,
        [{ ...baseResponseComment, threadId: "t1", messageId: "a2" }],
        "u2",
      ),
    ).toBeUndefined();
  });

  it("skips replay/anchor validation for thread reply drafts", () => {
    expect(
      findOrphanedResponseComment(
        projection,
        [{ ...baseResponseComment, threadId: "t1", messageId: "missing" }],
      ),
    ).toBeUndefined();
  });
});

describe("responseTurnNumberForMessage", () => {
  it("derives the turn number from the projected transcript", () => {
    const projection = projectTranscript({
      messages: [
        userMsg("u1", "one"),
        assistantMsg("a1", "answer one"),
        userMsg("u2", "two"),
        assistantMsg("a2", "answer two"),
      ],
      isRunning: false,
    });
    expect(responseTurnNumberForMessage(projection, "a1")).toBe(1);
    expect(responseTurnNumberForMessage(projection, "a2")).toBe(2);
    expect(responseTurnNumberForMessage(projection, "missing")).toBe(0);
  });
});
