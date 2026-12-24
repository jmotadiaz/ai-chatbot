/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupMswServer } from "../../helpers/msw-server";
import {
  useCodingAgent,
  type ReadonlyCodingAgentResult,
  type UseCodingAgentResult,
} from "@/lib/features/code/hooks/use-coding-agent";

function makeSseResponse(events: object[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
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

let snapshotResponse: Record<string, unknown> = {
  messages: [],
  cursor: null,
  running: false,
};
let connectBodies: Record<string, unknown>[] = [];

setupMswServer(
  http.get(snapshotUrl, () => HttpResponse.json(snapshotResponse)),
  http.post(connectUrl, async ({ request }) => {
    connectBodies.push((await request.json()) as Record<string, unknown>);
    return makeSseResponse([
      { type: "RUN_STARTED", threadId: "s", runId: "connect-r" },
      {
        type: "MESSAGES_SNAPSHOT",
        messages: [{ id: "a2", role: "assistant", content: "from stream" }],
      },
      { type: "RUN_FINISHED", threadId: "s", runId: "connect-r" },
    ]);
  }),
  http.post(traceUrl, () => new HttpResponse(null, { status: 204 })),
);

let observed: ReadonlyCodingAgentResult | undefined;

function ReadonlyHarness() {
  const result = useCodingAgent({
    mode: "readonly",
    project: "p",
    sessionId: "s",
  });
  observed = result;
  // @ts-expect-error readonly results expose no sendMessage
  result.sendMessage?.("nope");
  // @ts-expect-error readonly results expose no enqueueFollowUp
  void result.enqueueFollowUp?.("nope");
  // @ts-expect-error readonly results expose no clearQueue
  void result.clearQueue?.();
  // @ts-expect-error readonly results expose no promoteToSteering
  void result.promoteToSteering?.("nope");
  // @ts-expect-error readonly results expose no cancel
  void result.cancel?.();
  return (
    <p data-testid="messages">
      {result.items
        .map((item) => ("message" in item ? String(item.message.content) : ""))
        .join("|")}
    </p>
  );
}

beforeEach(() => {
  observed = undefined;
  snapshotResponse = {
    messages: [{ id: "a1", role: "assistant", content: "from snapshot" }],
    cursor: { epoch: "e1", seq: 2 },
    running: true,
  };
  connectBodies = [];
});

afterEach(cleanup);

describe("useCodingAgent readonly overload", () => {
  it("hydrates the snapshot, connects the stream, and exposes no mutating commands", async () => {
    render(<ReadonlyHarness />);

    await waitFor(() =>
      expect(screen.getByTestId("messages").textContent).toContain(
        "from snapshot",
      ),
    );
    await waitFor(() => expect(connectBodies.length).toBeGreaterThan(0));
    expect(connectBodies[0]!.forwardedProps).toEqual({
      afterSeq: 2,
      epoch: "e1",
    });
    await waitFor(() =>
      expect(screen.getByTestId("messages").textContent).toContain(
        "from stream",
      ),
    );

    expect(observed).not.toHaveProperty("sendMessage");
    expect(observed).not.toHaveProperty("enqueueFollowUp");
    expect(observed).not.toHaveProperty("clearQueue");
    expect(observed).not.toHaveProperty("promoteToSteering");
    expect(observed).not.toHaveProperty("cancel");
  });

  it("keeps the interactive overload's full result", () => {
    const interactiveResult: UseCodingAgentResult = {
      messages: [],
      items: [],
      renderKeyByMessageId: new Map(),
      toolErrors: new Map(),
      turnFiles: new Map(),
      isRunning: false,
      isLoading: false,
      sendMessage: async () => true,
      pendingQueues: { steering: [], followUp: [] },
      enqueueFollowUp: async () => {},
      clearQueue: async () => {},
      promoteToSteering: async () => {},
      status: { kind: "idle" },
      error: null,
      cancel: async () => null,
    };
    expect(interactiveResult.cancel).toBeTypeOf("function");
  });
});
