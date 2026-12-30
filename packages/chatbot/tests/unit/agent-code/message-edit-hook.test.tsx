/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupMswServer } from "../../helpers/msw-server";
import { useCodingAgent } from "@/lib/features/code/hooks/use-coding-agent";

function makeSseResponse(events: object[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const e of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        }
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

const HISTORY = [
  { id: "u1", role: "user", content: "first question" },
  { id: "a1", role: "assistant", content: "answer one" },
  { id: "u2", role: "user", content: "second question" },
  { id: "a2", role: "assistant", content: "answer two" },
];

const snapshotUrl = "*/api/agent/code/sessions/s/snapshot";
const runUrl = "*/api/agent/code";

let runRequests: Array<Record<string, unknown>> = [];
let snapshotCalls = 0;
let snapshotTurnFiles: Record<string, Array<{ path: string; status: string }>> | undefined;
let runFails = false;
let runEvents: object[] | null = null;
let accepted: boolean | undefined;

setupMswServer(
  http.get(snapshotUrl, () => {
    snapshotCalls += 1;
    return HttpResponse.json({
      messages: HISTORY,
      cursor: null,
      running: false,
      ...(snapshotTurnFiles ? { turnFiles: snapshotTurnFiles } : {}),
    });
  }),
  http.post(runUrl, async ({ request }) => {
    runRequests.push((await request.json()) as Record<string, unknown>);
    if (runFails) return new HttpResponse(null, { status: 500 });
    return makeSseResponse(
      runEvents ?? [
        { type: "RUN_STARTED", threadId: "s", runId: "r" },
        { type: "RUN_FINISHED", threadId: "s", runId: "r" },
      ],
    );
  }),
  http.post("*/api/agent/code/trace", () => new HttpResponse(null, { status: 204 })),
);

function Harness() {
  const { messages, turnFiles, sendMessage } = useCodingAgent({
    project: "p",
    sessionId: "s",
    modelId: "m",
  });
  return (
    <div>
      <button
        data-testid="edit"
        onClick={() => {
          void sendMessage("edited second question", {
            branchFromMessageId: "u2",
          }).then((result) => {
            accepted = result.accepted;
          });
        }}
      >
        edit
      </button>
      {messages.map((m) => (
        <p key={m.id} data-testid="message">
          {`${m.id}:${String(m.content)}`}
        </p>
      ))}
      <p data-testid="turn-file-keys">{[...turnFiles.keys()].join(",")}</p>
    </div>
  );
}

beforeEach(() => {
  runRequests = [];
  snapshotCalls = 0;
  snapshotTurnFiles = undefined;
  runFails = false;
  runEvents = null;
  accepted = undefined;
  window.localStorage.clear();
});

afterEach(cleanup);

describe("useCodingAgent Message Edit", () => {
  it("truncates the transcript optimistically and sends the branch alongside the run", async () => {
    render(<Harness />);
    await waitFor(() => expect(snapshotCalls).toBe(1));
    await waitFor(() => expect(screen.getAllByTestId("message")).toHaveLength(4));

    await act(async () => {
      screen.getByTestId("edit").click();
    });

    // The abandoned branch is gone in the same frame as the submit, and the
    // edited Message renders optimistically with an ephemeral id (never
    // reusing branchFromMessageId).
    await waitFor(() => {
      const rendered = screen.getAllByTestId("message").map((node) => node.textContent);
      expect(rendered).toHaveLength(3);
      expect(rendered[0]).toBe("u1:first question");
      expect(rendered[1]).toBe("a1:answer one");
      expect(rendered[2]).toMatch(/^optimistic-[^:]+:edited second question$/);
      expect(rendered[2]).not.toBe("u2:edited second question");
    });

    // The worker is told which Message the Turn rewinds to, and the request
    // carries the already-truncated list ending with the ephemeral optimistic id.
    expect(runRequests).toHaveLength(1);
    const body = runRequests[0]!;
    expect(body.forwardedProps).toEqual({ branchFromMessageId: "u2" });
    const sent = (body.messages as Array<{ id: string; content: unknown }>).map(
      (message) => message.id,
    );
    expect(sent).toHaveLength(3);
    expect(sent.slice(0, 2)).toEqual(["u1", "a1"]);
    expect(sent[2]).toMatch(/^optimistic-/);
    expect(sent[2]).not.toBe("u2");
  });

  it("hydrates turnFiles from SessionSnapshot without localStorage and prunes abandoned entries on MESSAGES_SNAPSHOT", async () => {
    snapshotTurnFiles = {
      a1: [{ path: "src/a.ts", status: "modified" }],
      a2: [{ path: "src/b.ts", status: "modified" }],
    };
    runEvents = [
      { type: "RUN_STARTED", threadId: "s", runId: "r" },
      {
        type: "MESSAGES_SNAPSHOT",
        messages: [
          { id: "u1", role: "user", content: "first question" },
          { id: "a1", role: "assistant", content: "answer one" },
          { id: "u2-new", role: "user", content: "edited second question" },
        ],
      },
      { type: "RUN_FINISHED", threadId: "s", runId: "r" },
    ];
    render(<Harness />);
    await waitFor(() => expect(snapshotCalls).toBe(1));
    await waitFor(() =>
      expect(screen.getByTestId("turn-file-keys").textContent).toBe("a1,a2"),
    );

    await act(async () => {
      screen.getByTestId("edit").click();
    });

    await waitFor(() =>
      expect(screen.getByTestId("turn-file-keys").textContent).toBe("a1"),
    );
    expect(window.localStorage.getItem("coding-agent:turn-files:s")).toBeNull();
  });

  it("puts the transcript and turnFiles back and reports the rejection when the run never reaches the worker", async () => {
    snapshotTurnFiles = {
      a1: [{ path: "src/a.ts", status: "modified" }],
      a2: [{ path: "src/b.ts", status: "modified" }],
    };
    runFails = true;
    render(<Harness />);
    await waitFor(() => expect(snapshotCalls).toBe(1));
    await waitFor(() => expect(screen.getAllByTestId("message")).toHaveLength(4));
    await waitFor(() =>
      expect(screen.getByTestId("turn-file-keys").textContent).toBe("a1,a2"),
    );

    await act(async () => {
      screen.getByTestId("edit").click();
    });

    await waitFor(() => expect(runRequests).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByTestId("message").map((node) => node.textContent)).toEqual([
        "u1:first question",
        "a1:answer one",
        "u2:second question",
        "a2:answer two",
      ]);
    });
    expect(screen.getByTestId("turn-file-keys").textContent).toBe("a1,a2");
    // Contract of the return value: a rejected run resolves `false`, which is
    // what lets the composer keep the edited text instead of dropping a draft
    // the worker never took.
    await waitFor(() => expect(accepted).toBe(false));
  });
});
