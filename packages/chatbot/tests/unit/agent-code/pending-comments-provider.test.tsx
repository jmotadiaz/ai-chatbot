/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PendingCommentsBar } from "@/components/code/comments/pending-comments-bar";
import {
  PendingCommentsProvider,
  usePendingComments,
} from "@/components/code/comments/pending-comments-provider";
import {
  CodingAgentSessionIdsProvider,
  useCodingAgentSessionIds,
} from "@/components/code/session-ids-context";
import type {
  FilePendingComment,
  PendingComment,
} from "@/lib/features/code/pending-comments/types";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const fileComment = (overrides: Partial<FilePendingComment> = {}): PendingComment => ({
  id: "c1",
  file: "src/a.ts",
  startLine: 3,
  endLine: 3,
  lineText: "const x = 1;",
  text: "fix this",
  createdAt: 1,
  ...overrides,
});

const PendingCommentsProbe: React.FC = () => {
  const { comments, upsert, clear } = usePendingComments();
  return (
    <div>
      <output data-testid="comments">
        {comments.map((comment) => comment.text).join(",")}
      </output>
      <button
        type="button"
        onClick={() =>
          upsert(
            fileComment({
              id: "c2",
              file: "src/b.ts",
              startLine: 5,
              endLine: 5,
              text: "second",
            }),
          )
        }
      >
        add second
      </button>
      <button type="button" onClick={clear}>
        clear comments
      </button>
    </div>
  );
};

const SessionIdsProbe: React.FC = () => {
  const ids = useCodingAgentSessionIds();
  return (
    <output data-testid="session-ids">
      {ids ? `${ids.project}:${ids.sessionId}` : "null"}
    </output>
  );
};

describe("PendingCommentsProvider", () => {
  it("loads persisted comments synchronously and exposes commands", () => {
    window.localStorage.setItem(
      "coding-agent:comments:s1",
      JSON.stringify([fileComment()]),
    );

    render(
      <PendingCommentsProvider sessionId="s1">
        <PendingCommentsProbe />
      </PendingCommentsProvider>,
    );

    expect(screen.getByTestId("comments").textContent).toBe("fix this");

    fireEvent.click(screen.getByText("add second"));
    expect(screen.getByTestId("comments").textContent).toBe("fix this,second");
    expect(
      JSON.parse(window.localStorage.getItem("coding-agent:comments:s1") ?? "[]"),
    ).toHaveLength(2);

    fireEvent.click(screen.getByText("clear comments"));
    expect(screen.getByTestId("comments").textContent).toBe("");
    expect(window.localStorage.getItem("coding-agent:comments:s1")).toBeNull();
  });

  it("rebuilds the store for a new session id and renders the new bar", () => {
    window.localStorage.setItem(
      "coding-agent:comments:s1",
      JSON.stringify([fileComment({ id: "c1", text: "session one" })]),
    );
    window.localStorage.setItem(
      "coding-agent:comments:s2",
      JSON.stringify([fileComment({ id: "c2", text: "session two" })]),
    );

    const view = render(
      <PendingCommentsProvider sessionId="s1">
        <PendingCommentsProbe />
        <PendingCommentsBar />
      </PendingCommentsProvider>,
    );

    expect(screen.getByTestId("comments").textContent).toBe("session one");
    expect(screen.getByTestId("pending-comments-bar")).toBeDefined();

    view.rerender(
      <PendingCommentsProvider sessionId="s2">
        <PendingCommentsProbe />
        <PendingCommentsBar />
      </PendingCommentsProvider>,
    );

    expect(screen.getByTestId("comments").textContent).toBe("session two");
    expect(
      within(screen.getByTestId("pending-comments-bar")).getByText("session two"),
    ).toBeDefined();

    fireEvent.click(screen.getByLabelText("Remove comment on src/a.ts line 3"));
    expect(screen.getByTestId("comments").textContent).toBe("");
    expect(screen.queryByTestId("pending-comments-bar")).toBeNull();
    expect(window.localStorage.getItem("coding-agent:comments:s2")).toBeNull();
    expect(window.localStorage.getItem("coding-agent:comments:s1")).not.toBeNull();
  });
});

describe("CodingAgentSessionIdsProvider", () => {
  it("provides memoized project and session ids to consumers", () => {
    render(
      <CodingAgentSessionIdsProvider project="proj" sessionId="sub-1">
        <SessionIdsProbe />
      </CodingAgentSessionIdsProvider>,
    );

    expect(screen.getByTestId("session-ids").textContent).toBe("proj:sub-1");
  });

  it("returns null outside the provider for safe test degradation", () => {
    render(<SessionIdsProbe />);
    expect(screen.getByTestId("session-ids").textContent).toBe("null");
  });
});
