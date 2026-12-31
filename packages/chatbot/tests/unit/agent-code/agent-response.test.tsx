/** @vitest-environment jsdom */
import { beforeEach, describe, it, expect, afterEach, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { CommentThread } from "coding-agent/protocol";
import { AgentResponse } from "@/components/code/agent-response";
import { TurnFilesChanged } from "@/components/code/turn-files-changed";
import {
  PendingCommentsProvider,
  usePendingComments,
} from "@/components/code/comments/pending-comments-provider";
import { CodingAgentSessionIdsProvider } from "@/components/code/session-ids-context";
import {
  isResponseComment,
  pendingCommentsStorageKey,
} from "@/lib/features/code/pending-comments/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

class InertIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("IntersectionObserver", InertIntersectionObserver);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const wrap = (ui: React.ReactNode) => (
  <CodingAgentSessionIdsProvider project="proj" sessionId="s1">
    <PendingCommentsProvider sessionId="s1">{ui}</PendingCommentsProvider>
  </CodingAgentSessionIdsProvider>
);

const ConnectedResponse: React.FC<{ content: string }> = ({ content }) => {
  const { comments } = usePendingComments();
  const responseComments = comments.filter(isResponseComment);
  return (
    <AgentResponse
      messageId="a-1"
      turnNumber={2}
      responseComments={responseComments}
    >
      {content}
    </AgentResponse>
  );
};

const CommentsProbe: React.FC = () => {
  const { comments } = usePendingComments();
  return <output data-testid="comments">{JSON.stringify(comments)}</output>;
};

function responseThread(
  overrides: Partial<CommentThread> = {},
): CommentThread {
  return {
    id: "t-1",
    anchor: {
      kind: "response",
      messageId: "a-1",
      startLine: 1,
      endLine: 2,
      excerpt: "First line\nsecond line",
    },
    resolved: false,
    messages: [
      {
        id: "tm-1",
        author: "user",
        text: "why?",
        userMessageId: "u-1",
        timestamp: 1,
      },
      {
        id: "tm-2",
        author: "agent",
        text: "**Bold** reply",
        userMessageId: "u-1",
        timestamp: 2,
      },
    ],
    ...overrides,
  };
}

const ConnectedThreadResponse: React.FC<{
  onAddCommentReply?: (thread: CommentThread, text: string) => void;
  onResolveCommentThread?: (
    threadId: string,
    resolved: boolean,
  ) => Promise<boolean>;
}> = ({ onAddCommentReply, onResolveCommentThread }) => {
  const { upsert } = usePendingComments();
  return (
    <AgentResponse
      messageId="a-1"
      turnNumber={2}
      responseThreads={[responseThread()]}
      onResolveCommentThread={onResolveCommentThread}
      onAddCommentReply={(thread, text) => {
        onAddCommentReply?.(thread, text);
        upsert({
          id: crypto.randomUUID(),
          kind: "response",
          threadId: thread.id,
          messageId:
            thread.anchor.kind === "response"
              ? thread.anchor.messageId
              : "a-1",
          turnNumber: 2,
          startLine: thread.anchor.startLine,
          endLine: thread.anchor.endLine,
          lineText: thread.anchor.excerpt,
          text,
          createdAt: Date.now(),
        });
      }}
    >
      {"First line\nsecond line\n\nSecond paragraph"}
    </AgentResponse>
  );
};

const renderThreadResponse = (
  props: {
    onAddCommentReply?: (thread: CommentThread, text: string) => void;
    onResolveCommentThread?: (
      threadId: string,
      resolved: boolean,
    ) => Promise<boolean>;
  } = {},
) =>
  render(
    wrap(
      <>
        <ConnectedThreadResponse {...props} />
        <CommentsProbe />
      </>,
    ),
  );

function renderResponse(content: string) {
  return render(
    wrap(
      <>
        <ConnectedResponse content={content} />
        <CommentsProbe />
      </>,
    ),
  );
}

async function writeComment(
  view: ReturnType<typeof renderResponse>,
  text: string,
) {
  const textarea = await waitFor(() =>
    view.getByPlaceholderText("Leave a comment…"),
  );
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.click(view.getByRole("button", { name: "Add to message" }));
}

function storedComments(view: ReturnType<typeof renderResponse>) {
  return JSON.parse(view.getByTestId("comments").textContent ?? "[]") as Array<
    Record<string, unknown>
  >;
}

describe("AgentResponse file references", () => {
  it("routes file: links to the full-file view", async () => {
    const { container } = render(
      wrap(
        <AgentResponse>
          {"See [`src/a.ts`](file:src/a.ts) for details."}
        </AgentResponse>,
      ),
    );
    await waitFor(() => {
      const link = container.querySelector('[data-testid="agent-file-link"]');
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe(
        "/agent/code/proj/s1/files?scope=tree&file=src%2Fa.ts",
      );
    });
  });

  it("renders file references as a split chip: basename link plus a collapsed full path", async () => {
    const { container } = render(
      wrap(
        <AgentResponse>
          {
            "See [`packages/coding-agent/src/session/session-file-lookup.ts`](file:packages/coding-agent/src/session/session-file-lookup.ts) for details."
          }
        </AgentResponse>,
      ),
    );

    await waitFor(() => {
      const link = container.querySelector('[data-testid="agent-file-link"]');
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe(
        "/agent/code/proj/s1/files?scope=tree&file=packages%2Fcoding-agent%2Fsrc%2Fsession%2Fsession-file-lookup.ts",
      );
      expect(link!.textContent).toContain("session-file-lookup.ts");
      expect(link!.textContent).not.toContain("packages/coding-agent");
      const toggle = container.querySelector(
        '[data-testid="agent-file-link-expand"]',
      );
      expect(toggle).not.toBeNull();
      expect(toggle!.getAttribute("aria-expanded")).toBe("false");
      expect(
        container.querySelector('[data-testid="agent-file-link-detail"]'),
      ).toBeNull();
    });
  });

  it("expands a file reference chip to the full path and collapses it again", async () => {
    const { container } = render(
      wrap(
        <AgentResponse>
          {
            "See [`packages/coding-agent/src/session/session-file-lookup.ts`](file:packages/coding-agent/src/session/session-file-lookup.ts) for details."
          }
        </AgentResponse>,
      ),
    );

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="agent-file-link-expand"]'),
      ).not.toBeNull();
    });
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="agent-file-link-expand"]',
    )!;

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(
        container.querySelector('[data-testid="agent-file-link-detail"]')
          ?.textContent,
      ).toContain(
        "packages/coding-agent/src/session/session-file-lookup.ts",
      );
    });

    fireEvent.click(toggle);
    expect(
      container.querySelector('[data-testid="agent-file-link-detail"]'),
    ).toBeNull();
  });

  it("copies the full path from the expanded file reference detail", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    try {
      const { container } = render(
        wrap(
          <AgentResponse>
            {
              "See [`packages/coding-agent/src/session/session-file-lookup.ts`](file:packages/coding-agent/src/session/session-file-lookup.ts) for details."
            }
          </AgentResponse>,
        ),
      );

      await waitFor(() => {
        expect(
          container.querySelector('[data-testid="agent-file-link-expand"]'),
        ).not.toBeNull();
      });
      fireEvent.click(
        container.querySelector<HTMLButtonElement>(
          '[data-testid="agent-file-link-expand"]',
        )!,
      );
      await waitFor(() => {
        expect(
          container.querySelector('[data-testid="agent-file-link-copy"]'),
        ).not.toBeNull();
      });
      fireEvent.click(
        container.querySelector<HTMLButtonElement>(
          '[data-testid="agent-file-link-copy"]',
        )!,
      );

      await waitFor(() => {
        expect(
          container.querySelector('[data-testid="agent-file-link-copy"]')
            ?.textContent,
        ).toContain("Copiado");
      });
      expect(writeText).toHaveBeenCalledWith(
        "packages/coding-agent/src/session/session-file-lookup.ts",
      );
    } finally {
      delete (window.navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it("shows the label line suffix on the chip and deep-links to that line", async () => {
    const { container } = render(
      wrap(<AgentResponse>{"See [`src/a.ts:42`](file:src/a.ts) for details."}</AgentResponse>),
    );

    await waitFor(() => {
      const link = container.querySelector('[data-testid="agent-file-link"]');
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe(
        "/agent/code/proj/s1/files?scope=tree&file=src%2Fa.ts&line=42",
      );
      expect(link!.textContent).toContain("a.ts:42");
    });
  });

  it("preserves custom link text on the chip while the detail shows the path", async () => {
    const { container } = render(
      wrap(
        <AgentResponse>
          {"See [the session manager](file:src/session-manager.ts) for details."}
        </AgentResponse>,
      ),
    );

    await waitFor(() => {
      const link = container.querySelector('[data-testid="agent-file-link"]');
      expect(link).not.toBeNull();
      expect(link!.textContent).toContain("the session manager");
    });
    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="agent-file-link-expand"]',
      )!,
    );
    expect(
      container.querySelector('[data-testid="agent-file-link-detail"]')
        ?.textContent,
    ).toContain("src/session-manager.ts");
  });

  it("renders unsafe file references as plain text", async () => {
    const { container } = render(
      wrap(<AgentResponse>{"Bad [link](file:../outside.ts)."}</AgentResponse>),
    );
    await waitFor(() => {
      expect(container.textContent).toContain("link");
    });
    expect(container.querySelector('[data-testid="agent-file-link"]')).toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });

  it("keeps regular links external", async () => {
    const { container } = render(
      wrap(<AgentResponse>{"Docs at [example](https://example.com)."}</AgentResponse>),
    );
    await waitFor(() => {
      const link = container.querySelector("a");
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe("https://example.com");
      expect(link!.getAttribute("target")).toBe("_blank");
    });
  });
});

describe("AgentResponse response comments", () => {
  it("stores a response range on double-click (not single click) and via the marker button", async () => {
    const view = renderResponse(
      "First line\nsecond line\n\nSecond paragraph",
    );

    const firstBlock = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 1",
      }),
    );
    fireEvent.click(firstBlock);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();

    fireEvent.doubleClick(firstBlock);
    await writeComment(view, "tighten this paragraph");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          messageId: "a-1",
          turnNumber: 2,
          startLine: 1,
          endLine: 2,
          lineText: "First line\nsecond line",
          text: "tighten this paragraph",
        }),
      ]);
    });

    fireEvent.click(
      view.getByRole("button", {
        name: "Add comment on block starting at line 4",
      }),
    );
    await writeComment(view, "expand second paragraph");

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(2);
      expect(storedComments(view)[1]).toEqual(
        expect.objectContaining({
          startLine: 4,
          endLine: 4,
          lineText: "Second paragraph",
          text: "expand second paragraph",
        }),
      );
    });
  });

  it("comments an exact code line on double-click while preserving the copy control", async () => {
    const view = renderResponse("Before\n\n```ts\nconst x = 1;\n```");

    const copy = await waitFor(() => view.getByTitle("Copy Code"));
    expect(copy).not.toBeNull();
    const codeLine = await waitFor(() =>
      view.getByRole("button", { name: "Comment on line 4" }),
    );
    fireEvent.click(codeLine);
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    fireEvent.doubleClick(codeLine);
    await writeComment(view, "rename this");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          startLine: 4,
          endLine: 4,
          lineText: "const x = 1;",
          text: "rename this",
        }),
      ]);
    });
  });

  it("anchors a list item to its source line rather than the whole list", async () => {
    const view = renderResponse("- alpha\n- beta");

    fireEvent.doubleClick(
      await waitFor(() =>
        view.getByRole("listitem", { name: "Comment on line 2" }),
      ),
    );
    await writeComment(view, "drop beta");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          startLine: 2,
          endLine: 2,
          lineText: "- beta",
          text: "drop beta",
        }),
      ]);
    });

    const editMarker = await waitFor(() =>
      view.getByRole("button", { name: "Edit comment on line 2" }),
    );
    expect(editMarker.className).toContain("opacity-100");
    fireEvent.click(editMarker);
    const textarea = await waitFor(() =>
      view.getByPlaceholderText("Leave a comment…"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("drop beta");
  });

  it("replaces the comment on the same anchor instead of creating duplicates", async () => {
    const view = renderResponse("# Title");

    fireEvent.doubleClick(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Comment on Markdown block starting at line 1",
        }),
      ),
    );
    await writeComment(view, "first version");

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(1);
      expect(storedComments(view)[0]?.text).toBe("first version");
    });

    fireEvent.doubleClick(
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 1",
      }),
    );
    const textarea = await waitFor(() =>
      view.getByPlaceholderText("Leave a comment…"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("first version");
    fireEvent.change(textarea, { target: { value: "updated version" } });
    fireEvent.click(view.getByRole("button", { name: "Update" }));

    await waitFor(() => {
      const comments = storedComments(view);
      expect(comments).toHaveLength(1);
      expect(comments[0]?.text).toBe("updated version");
    });
  });

  it("maintains accurate anchors across multiple sections without index drift", async () => {
    const markdown = [
      "### Alcance e interacción",
      "",
      "- Punto 1",
      "- Punto 2",
      "",
      "### Implementación y performance",
      "",
      "- Punto A",
      "",
      "### Veredicto",
      "",
      "Texto del veredicto final",
    ].join("\n");

    const view = renderResponse(markdown);

    const veredictoHeading = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 10",
      }),
    );
    fireEvent.doubleClick(veredictoHeading);
    await writeComment(view, "comentario en veredicto");

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          startLine: 10,
          endLine: 10,
          lineText: "### Veredicto",
          text: "comentario en veredicto",
        }),
      ]);
    });

    const veredictoText = await waitFor(() =>
      view.getByRole("button", {
        name: "Comment on Markdown block starting at line 12",
      }),
    );
    fireEvent.doubleClick(veredictoText);
    await writeComment(view, "comentario en texto");

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(2);
    });
  });

  it("edits a legacy start=end comment into a block range without duplicating it", async () => {
    window.localStorage.setItem(
      pendingCommentsStorageKey("s1"),
      JSON.stringify([
        {
          id: "legacy-response-comment",
          kind: "response",
          messageId: "a-1",
          turnNumber: 2,
          startLine: 1,
          endLine: 1,
          lineText: "First line",
          text: "old comment",
          createdAt: 100,
        },
      ]),
    );

    const view = renderResponse("First line\nsecond line");
    const marker = await waitFor(() =>
      view.getByRole("button", {
        name: "Edit comment on block starting at line 1",
      }),
    );
    fireEvent.click(marker);

    const textarea = await waitFor(() =>
      view.getByPlaceholderText("Leave a comment…"),
    );
    expect((textarea as HTMLTextAreaElement).value).toBe("old comment");
    fireEvent.change(textarea, { target: { value: "updated range" } });
    fireEvent.click(view.getByRole("button", { name: "Update" }));

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          id: "legacy-response-comment",
          startLine: 1,
          endLine: 2,
          lineText: "First line\nsecond line",
          text: "updated range",
        }),
      ]);
    });
    expect(storedComments(view)).toHaveLength(1);
  });
});

describe("AgentResponse floating response threads", () => {
  it("keeps the block marked for an open thread and toggles a floating panel outside the response", async () => {
    const thread = responseThread({
      messages: [
        {
          id: "tm-1",
          author: "user",
          text: "why?",
          userMessageId: "u-1",
          timestamp: 1,
        },
        {
          id: "tm-2",
          author: "agent",
          text: "**Bold** reply\n\n```ts\nconst x = 1;\n```",
          userMessageId: "u-1",
          timestamp: 2,
        },
      ],
    });
    const view = render(
      wrap(
        <AgentResponse
          messageId="a-1"
          turnNumber={2}
          responseThreads={[thread]}
          commentThreadStatus={() => "answered"}
        >
          {"First line\nsecond line\n\nSecond paragraph"}
        </AgentResponse>,
      ),
    );

    const block = await waitFor(() =>
      view.container.querySelector<HTMLElement>(
        '[data-comment-block="1"]',
      ),
    );
    expect(block?.getAttribute("data-commented")).toBe("true");
    expect(block?.getAttribute("data-thread-open")).toBe("true");
    const marker = view.getByRole("button", {
      name: "Show comment thread on block starting at line 1",
    });
    expect(marker.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(marker);

    const panel = await waitFor(() =>
      view.getByTestId("comment-thread-panel"),
    );
    expect(panel.getAttribute("data-thread-id")).toBe("t-1");
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("data-comment-panel")).toBe("true");
    expect(panel.getAttribute("data-layout")).toBe("popover");
    expect(panel.closest("[data-comment-block]")).toBeNull();
    expect(view.container.contains(panel)).toBe(false);
    expect(within(panel).getByText("why?")).toBeDefined();
    await waitFor(() => {
      expect(
        panel.querySelector('[data-streamdown="strong"]')?.textContent,
      ).toBe("Bold");
      expect(
        panel.querySelector('[data-streamdown="code-block"]'),
      ).not.toBeNull();
    });
    expect(within(panel).queryByText(/Send now|Resend/)).toBeNull();

    // The marker now reflects the expanded state and closes the panel on click.
    const expandedMarker = view.getByRole("button", {
      name: "Collapse comment thread on block starting at line 1",
    });
    expect(expandedMarker.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(expandedMarker);
    await waitFor(() =>
      expect(view.queryByTestId("comment-thread-panel")).toBeNull(),
    );
    expect(
      view.container
        .querySelector('[data-comment-block="1"]')
        ?.getAttribute("data-commented"),
    ).toBe("true");

    // Keyboard activation on the block opens the floating thread panel too.
    const reopenedBlock = view.container.querySelector<HTMLElement>(
      '[data-comment-block="1"]',
    )!;
    fireEvent.keyDown(reopenedBlock, { key: "Enter" });
    await waitFor(() =>
      expect(view.getByTestId("comment-thread-panel")).toBeDefined(),
    );
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
  });

  it("uses a bottom sheet at <= 820px and Escape closes it returning focus to the anchor", async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 800;
    try {
      const view = render(
        wrap(
          <AgentResponse
            messageId="a-1"
            turnNumber={2}
            responseThreads={[responseThread()]}
          >
            {"First line\nsecond line"}
          </AgentResponse>,
        ),
      );
      const marker = await waitFor(() =>
        view.getByRole("button", {
          name: "Show comment thread on block starting at line 1",
        }),
      );
      expect(marker.getAttribute("aria-haspopup")).toBe("dialog");
      fireEvent.click(marker);

      const panel = await waitFor(() =>
        view.getByTestId("comment-thread-panel"),
      );
      expect(panel.getAttribute("data-layout")).toBe("sheet");

      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() =>
        expect(view.queryByTestId("comment-thread-panel")).toBeNull(),
      );
      expect(document.activeElement).toBe(marker);
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it("shows Replying… with role=status, No reply, and disables Resolve during a Turn", async () => {
    const onResolve = vi.fn().mockResolvedValue(true);
    const view = render(
      wrap(
        <AgentResponse
          messageId="a-1"
          turnNumber={2}
          responseThreads={[responseThread()]}
          commentThreadStatus={() => "replying"}
          isRunning
          onResolveCommentThread={onResolve}
        >
          {"First line\nsecond line"}
        </AgentResponse>,
      ),
    );

    fireEvent.click(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Show comment thread on block starting at line 1",
        }),
      ),
    );
    const inline = await waitFor(() =>
      view.getByTestId("comment-thread-panel"),
    );
    const badge = within(inline).getByRole("status");
    expect(badge.textContent).toBe("Replying…");
    expect(
      within(inline)
        .getByRole("button", { name: "Resolve" })
        .hasAttribute("disabled"),
    ).toBe(true);

    view.rerender(
      wrap(
        <AgentResponse
          messageId="a-1"
          turnNumber={2}
          responseThreads={[responseThread()]}
          commentThreadStatus={() => "no_reply"}
          isRunning={false}
          onResolveCommentThread={onResolve}
        >
          {"First line\nsecond line"}
        </AgentResponse>,
      ),
    );

    const updated = view.getByTestId("comment-thread-panel");
    expect(within(updated).getByText("No reply")).toBeDefined();
    expect(
      within(updated)
        .getByRole("button", { name: "Resolve" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("adds replies to PendingCommentsStore with threadId via the button and Cmd/Ctrl+Enter", async () => {
    const onAddReply = vi.fn();
    const view = renderThreadResponse({ onAddCommentReply: onAddReply });

    fireEvent.click(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Show comment thread on block starting at line 1",
        }),
      ),
    );
    const inline = await waitFor(() =>
      view.getByTestId("comment-thread-panel"),
    );
    const replyBox = within(inline).getByPlaceholderText("Reply…");
    const addButton = within(inline).getByRole("button", {
      name: "Add to message",
    });
    expect(addButton.hasAttribute("disabled")).toBe(true);

    fireEvent.change(replyBox, { target: { value: "follow up" } });
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(storedComments(view)).toEqual([
        expect.objectContaining({
          kind: "response",
          messageId: "a-1",
          turnNumber: 2,
          threadId: "t-1",
          startLine: 1,
          endLine: 2,
          lineText: "First line\nsecond line",
          text: "follow up",
        }),
      ]);
    });
    expect(onAddReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t-1" }),
      "follow up",
    );
    expect((replyBox as HTMLTextAreaElement).value).toBe("");

    fireEvent.change(replyBox, { target: { value: "second reply" } });
    fireEvent.keyDown(replyBox, { key: "Enter", ctrlKey: true });

    await waitFor(() => {
      expect(storedComments(view)).toHaveLength(1);
      expect(storedComments(view)[0]).toEqual(
        expect.objectContaining({
          kind: "response",
          messageId: "a-1",
          threadId: "t-1",
          text: "second reply",
        }),
      );
    });
    expect((replyBox as HTMLTextAreaElement).value).toBe("");
  });

  it("opens the floating thread panel instead of the composer on marked blocks and code lines", async () => {
    const view = render(
      wrap(
        <AgentResponse
          messageId="a-1"
          turnNumber={2}
          responseThreads={[responseThread()]}
        >
          {"First line\nsecond line\n\n```ts\nconst x = 1;\n```"}
        </AgentResponse>,
      ),
    );

    const block = await waitFor(() =>
      view.container.querySelector<HTMLElement>(
        '[data-comment-block="1"]',
      ),
    );
    fireEvent.click(block!);
    await waitFor(() =>
      expect(view.getByTestId("comment-thread-panel")).toBeDefined(),
    );
    expect(view.queryByPlaceholderText("Leave a comment…")).toBeNull();
    cleanup();

    const codeView = render(
      wrap(
        <AgentResponse
          messageId="a-1"
          turnNumber={2}
          responseThreads={[
            responseThread({
              id: "t-code",
              anchor: {
                kind: "response",
                messageId: "a-1",
                startLine: 5,
                endLine: 5,
                excerpt: "const x = 1;",
              },
            }),
          ]}
        >
          {"First line\nsecond line\n\n```ts\nconst x = 1;\n```"}
        </AgentResponse>,
      ),
    );
    const codeLine = await waitFor(() =>
      codeView.getByRole("button", {
        name: "Show comment thread on line 5",
      }),
    );
    fireEvent.click(codeLine);
    await waitFor(() =>
      expect(codeView.getByTestId("comment-thread-panel")).toBeDefined(),
    );
    expect(codeView.queryByPlaceholderText("Leave a comment…")).toBeNull();
  });

  it("invokes onResolveCommentThread and closes the floating panel on success", async () => {
    const onResolve = vi.fn().mockResolvedValue(true);
    const view = renderThreadResponse({
      onResolveCommentThread: onResolve,
    });

    fireEvent.click(
      await waitFor(() =>
        view.getByRole("button", {
          name: "Show comment thread on block starting at line 1",
        }),
      ),
    );
    const panel = await waitFor(() =>
      view.getByTestId("comment-thread-panel"),
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Resolve" }));
    expect(onResolve).toHaveBeenCalledWith("t-1", true);
    await waitFor(() =>
      expect(view.queryByTestId("comment-thread-panel")).toBeNull(),
    );
  });
});

describe("TurnFilesChanged", () => {
  it("links each file to the diff view", () => {
    const { getByText, container } = render(
      wrap(
        <TurnFilesChanged
          files={[
            { path: "src/a.ts", status: "modified" },
            { path: "new.ts", status: "untracked" },
          ]}
        />,
      ),
    );
    expect(getByText("Files changed")).toBeDefined();
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]!.getAttribute("href")).toBe(
      "/agent/code/proj/s1/files?scope=uncommitted&file=src%2Fa.ts",
    );
    expect(links[1]!.getAttribute("href")).toBe(
      "/agent/code/proj/s1/files?scope=uncommitted&file=new.ts",
    );
  });

  it("renders nothing for an empty list", () => {
    const { container } = render(wrap(<TurnFilesChanged files={[]} />));
    expect(
      container.querySelector('[data-testid="turn-files-changed"]'),
    ).toBeNull();
  });
});
