/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { Message } from "@ag-ui/client";
import { http, HttpResponse } from "msw";
import { setupMswServer } from "../../helpers/msw-server";
import {
  useCodingAgent,
  type SessionSnapshot,
} from "@/lib/features/code/hooks/use-coding-agent";
import { FILES_CHANGED_EVENT } from "@/lib/features/code/turn-files";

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

const snapshotUrl = "*/api/agent/code/sessions/s/snapshot";
const connectUrl = "*/api/agent/code/connect";
const traceUrl = "*/api/agent/code/trace";

let snapshotCallCount = 0;
let snapshotResponse: Record<string, unknown> = {
  messages: [],
  cursor: null,
  running: false,
};
let connectEvents: object[] | null = null;
let connectBodies: Record<string, unknown>[] = [];

setupMswServer(
  http.get(snapshotUrl, () => {
    snapshotCallCount += 1;
    return HttpResponse.json(snapshotResponse);
  }),
  http.post(connectUrl, async ({ request }) => {
    connectBodies.push((await request.json()) as Record<string, unknown>);
    return makeSseResponse(
      connectEvents ?? [
        { type: "RUN_STARTED", threadId: "s", runId: "connect-r" },
        { type: "RUN_FINISHED", threadId: "s", runId: "connect-r" },
      ],
    );
  }),
  http.post(traceUrl, () => new HttpResponse(null, { status: 204 })),
);

const SEEDED_MESSAGES = [
  { id: "u1", role: "user", content: "seeded prompt" } as Message,
  { id: "a1", role: "assistant", content: "seeded answer" } as Message,
];

function seed(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    messages: SEEDED_MESSAGES,
    cursor: { epoch: "epoch-1", seq: 42 },
    running: false,
    ...overrides,
  };
}

function Harness({
  initialSnapshot,
}: {
  initialSnapshot?: SessionSnapshot | null;
}) {
  const { messages, isLoading, turnFiles } = useCodingAgent({
    project: "p",
    sessionId: "s",
    modelId: "m",
    initialSnapshot,
  });
  const serializedTurnFiles = [...turnFiles.entries()]
    .map(([id, files]) => `${id}:${files.map((f) => `${f.path}(${f.status})`).join("+")}`)
    .join("|");
  return (
    <div>
      <p data-testid="is-loading">{String(isLoading)}</p>
      <p data-testid="turn-files">{serializedTurnFiles}</p>
      {messages.map((m) => (
        <p key={m.id} data-testid={`m-${m.role}`}>
          {String(m.content)}
        </p>
      ))}
    </div>
  );
}

describe("useCodingAgent seeded from the server render", () => {
  beforeEach(() => {
    snapshotCallCount = 0;
    snapshotResponse = { messages: [], cursor: null, running: false };
    connectEvents = null;
    connectBodies = [];
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the seeded conversation without fetching the snapshot", async () => {
    render(<Harness initialSnapshot={seed()} />);

    expect(screen.getByTestId("m-user").textContent).toBe("seeded prompt");
    expect(screen.getByTestId("m-assistant").textContent).toBe("seeded answer");
    expect(screen.getByTestId("is-loading").textContent).toBe("false");

    // Nothing should ever ask the BFF for what SSR already delivered.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(snapshotCallCount).toBe(0);
  });

  it("does not connect when the seeded session is not running", async () => {
    render(<Harness initialSnapshot={seed()} />);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connectBodies).toHaveLength(0);
  });

  it("resumes straight from the seeded cursor when the session is running", async () => {
    render(<Harness initialSnapshot={seed({ running: true })} />);

    await waitFor(() => expect(connectBodies.length).toBeGreaterThan(0));
    expect(connectBodies[0]!.forwardedProps).toEqual({
      afterSeq: 42,
      epoch: "epoch-1",
    });
    expect(snapshotCallCount).toBe(0);
  });

  it("falls back to fetching the snapshot when the server render produced none", async () => {
    snapshotResponse = {
      messages: SEEDED_MESSAGES,
      cursor: { epoch: "epoch-1", seq: 10 },
      running: false,
      turnFiles: {
        a1: [{ path: "src/detached.ts", status: "added" }],
      },
    };
    render(<Harness initialSnapshot={null} />);

    await waitFor(() => expect(snapshotCallCount).toBe(1));
    expect(screen.getByTestId("is-loading").textContent).toBe("false");
    expect(screen.getByTestId("turn-files").textContent).toBe(
      "a1:src/detached.ts(added)",
    );
  });

  it("hydrates turnFiles directly from the SSR seed without localStorage", () => {
    render(
      <Harness
        initialSnapshot={seed({
          turnFiles: {
            a1: [{ path: "src/ssr.ts", status: "modified" }],
          },
        })}
      />,
    );

    expect(screen.getByTestId("turn-files").textContent).toBe(
      "a1:src/ssr.ts(modified)",
    );
    expect(snapshotCallCount).toBe(0);
    expect(window.localStorage.length).toBe(0);
  });

  it("anchors live FILES_CHANGED_EVENT by explicit assistantMessageId (with fallback when omitted)", async () => {
    connectEvents = [
      { type: "RUN_STARTED", threadId: "s", runId: "connect-r" },
      {
        type: "CUSTOM",
        name: FILES_CHANGED_EVENT,
        value: {
          runId: "connect-r",
          assistantMessageId: "explicit-anchor-id",
          files: [{ path: "src/live.ts", status: "modified" }],
        },
      },
      {
        type: "CUSTOM",
        name: FILES_CHANGED_EVENT,
        value: {
          runId: "connect-r",
          files: [{ path: "src/legacy.ts", status: "untracked" }],
        },
      },
      { type: "RUN_FINISHED", threadId: "s", runId: "connect-r" },
    ];
    render(<Harness initialSnapshot={seed({ running: true })} />);

    await waitFor(() =>
      expect(screen.getByTestId("turn-files").textContent).toBe(
        "explicit-anchor-id:src/live.ts(modified)|a1:src/legacy.ts(untracked)",
      ),
    );
    expect(window.localStorage.length).toBe(0);
  });
});
