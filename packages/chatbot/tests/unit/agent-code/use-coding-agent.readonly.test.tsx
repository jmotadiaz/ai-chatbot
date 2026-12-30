/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupMswServer } from "../../helpers/msw-server";
import { makeSseResponse } from "../../helpers/agent-code-chat-seam";
import {
  useCodingAgent,
  type ReadonlyCodingAgentResult,
  type UseCodingAgentResult,
} from "@/lib/features/code/hooks/use-coding-agent";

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
  // @ts-expect-error readonly results expose no setCommentThreadResolved
  void result.setCommentThreadResolved?.("t1", true);
  return (
    <p data-testid="messages">
      {result.projection.blocks
        .map((block) => (block.kind === "cycle" ? "" : String(block.message.content)))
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
    expect(observed).not.toHaveProperty("setCommentThreadResolved");
  });

  it("keeps the interactive overload's full result", () => {
    const interactiveResult: UseCodingAgentResult = {
      messages: [],
      projection: {
        blocks: [],
        turnFilesByBlockId: new Map(),
        commentThreads: [],
        activeTurnThreadIds: [],
        commentThreadStatus: () => "answered",
        commentCardsByUserMessageId: new Map(),
      },
      renderKeyByMessageId: new Map(),
      toolErrors: new Map(),
      turnFiles: new Map(),
      commentThreads: [],
      isRunning: false,
      isLoading: false,
      sendMessage: async () => ({ accepted: true }),
      setCommentThreadResolved: async () => true,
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
