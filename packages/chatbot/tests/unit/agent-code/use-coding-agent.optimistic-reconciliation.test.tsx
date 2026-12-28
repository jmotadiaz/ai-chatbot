/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupMswServer } from "../../helpers/msw-server";
import type { SessionSnapshot } from "@/lib/features/code/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/providers", () => ({
  useSidebarContext: () => ({
    showSidebar: false,
    setShowSidebar: () => {},
    toggleSidebar: () => {},
  }),
}));
vi.mock("@/app/actions/theme", () => ({ updateTheme: vi.fn() }));

const { useCodingAgent } = await import(
  "@/lib/features/code/hooks/use-coding-agent"
);
const { AgentConversation } = await import(
  "@/components/code/agent-conversation"
);
const { PendingCommentsProvider } = await import(
  "@/components/code/comments/pending-comments-provider"
);
const { CodingAgentSessionIdsProvider } = await import(
  "@/components/code/session-ids-context"
);

interface ControllableSse {
  response: Response;
  push: (event: object) => void;
  close: () => void;
}

function makeControllableSse(signal?: AbortSignal | null): ControllableSse {
  const encoder = new TextEncoder();
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        signal?.addEventListener("abort", () => {
          if (closed) return;
          closed = true;
          controller.error(
            Object.assign(new Error("BodyStreamBuffer was aborted"), {
              name: "AbortError",
            }),
          );
        });
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  return {
    response,
    push(event: object) {
      if (closed) return;
      streamController.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close() {
      if (closed) return;
      closed = true;
      streamController.close();
    },
  };
}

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

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

let snapshotHandler: (sessionId: string) => SessionSnapshot;
let runHandler: (request: Request, body: Record<string, unknown>) => Response;
let connectHandler: (request: Request, body: Record<string, unknown>) => Response;
let snapshotCalls: string[] = [];
let connectCalls: Array<Record<string, unknown>> = [];

setupMswServer(
  http.get("*/api/agent/code/sessions/:sessionId/snapshot", ({ params }) => {
    const id = String(params.sessionId);
    snapshotCalls.push(id);
    return HttpResponse.json(snapshotHandler(id));
  }),
  http.post("*/api/agent/code", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return runHandler(request, body);
  }),
  http.post("*/api/agent/code/connect", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    connectCalls.push(body);
    return connectHandler(request, body);
  }),
  http.post("*/api/agent/code/trace", () => new HttpResponse(null, { status: 204 })),
);

interface HarnessProps {
  sessionId?: string;
  onEditUserMessage?: (messageId: string) => void;
  latestRenderKeyMap?: { current: ReadonlyMap<string, string> };
}

function ConversationHarness({
  sessionId = "s1",
  onEditUserMessage,
  latestRenderKeyMap,
}: HarnessProps) {
  const {
    messages,
    projection,
    renderKeyByMessageId,
    isRunning,
    status,
    sendMessage,
  } = useCodingAgent({
    project: "p",
    sessionId,
    modelId: "m",
  });

  if (latestRenderKeyMap) {
    latestRenderKeyMap.current = renderKeyByMessageId;
  }

  return (
    <div>
      <button
        data-testid="send-normal"
        onClick={() => void sendMessage("hello from user")}
      >
        send
      </button>
      <button
        data-testid="send-edit"
        onClick={() =>
          void sendMessage("edited second question", {
            branchFromMessageId: "u2",
          })
        }
      >
        edit
      </button>
      <output data-testid="message-ids">
        {messages.map((m) => m.id).join(",")}
      </output>
      <output data-testid="render-keys">
        {JSON.stringify([...renderKeyByMessageId.entries()])}
      </output>
      <CodingAgentSessionIdsProvider project="p" sessionId={sessionId}>
        <PendingCommentsProvider sessionId={sessionId}>
          <AgentConversation
            projection={projection}
            renderKeyByMessageId={renderKeyByMessageId}
            isRunning={isRunning}
            status={status}
            onEditUserMessage={isRunning ? undefined : onEditUserMessage}
          />
        </PendingCommentsProvider>
      </CodingAgentSessionIdsProvider>
    </div>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  snapshotCalls = [];
  connectCalls = [];
  snapshotHandler = () => ({ messages: [], cursor: null, running: false });
  runHandler = () =>
    makeSseResponse([
      { type: "RUN_STARTED", threadId: "s1", runId: "r1" },
      { type: "RUN_FINISHED", threadId: "s1", runId: "r1" },
    ]);
  connectHandler = () =>
    makeSseResponse([
      { type: "RUN_STARTED", threadId: "s1", runId: "c1" },
      { type: "RUN_FINISHED", threadId: "s1", runId: "c1" },
    ]);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
});

afterEach(cleanup);

describe("useCodingAgent optimistic reconciliation and renderKey stability", () => {
  it("reconciles a normal send from optimistic-... to the worker UUID without remounting UserMessage and updates onEdit", async () => {
    let activeStream: ControllableSse | null = null;
    runHandler = (request) => {
      activeStream = makeControllableSse(request.signal);
      return activeStream.response;
    };

    const onEdit = vi.fn();
    const { container } = render(
      <ConversationHarness onEditUserMessage={onEdit} />,
    );
    await waitFor(() => expect(snapshotCalls).toEqual(["s1"]));

    // Send a normal prompt: renders immediately with an ephemeral optimistic-... id.
    act(() => {
      screen.getByTestId("send-normal").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toMatch(
        /^optimistic-/,
      );
    });
    const optimisticId = screen.getByTestId("message-ids").textContent!;
    expect(optimisticId).toMatch(/^optimistic-/);

    // Capture the exact mounted DOM nodes for the optimistic user bubble before
    // MESSAGES_SNAPSHOT arrives.
    const userRoleBefore = container.querySelector('[data-role="user"]');
    const blockWrapperBefore = userRoleBefore?.parentElement ?? null;
    expect(userRoleBefore).not.toBeNull();
    expect(blockWrapperBefore).not.toBeNull();
    expect(userRoleBefore?.textContent).toContain("hello from user");

    // Worker opens the run and emits MESSAGES_SNAPSHOT with its persisted UUID.
    const workerUuid = "11111111-1111-4111-8111-111111111111";
    act(() => {
      activeStream!.push({ type: "RUN_STARTED", threadId: "s1", runId: "r1" });
      activeStream!.push({
        type: "MESSAGES_SNAPSHOT",
        messages: [{ id: workerUuid, role: "user", content: "hello from user" }],
      });
      activeStream!.push({ type: "RUN_FINISHED", threadId: "s1", runId: "r1" });
      activeStream!.close();
    });

    // The message id switches to the worker UUID and renderKeyByMessageId maps
    // the persisted UUID back to the initial optimistic key.
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe(workerUuid);
    });
    expect(JSON.parse(screen.getByTestId("render-keys").textContent!)).toEqual([
      [workerUuid, optimisticId],
    ]);

    // React kept the exact same DOM subtree mounted (no remount -> no replay
    // of UserMessage's entrance animation).
    const userRoleAfter = container.querySelector('[data-role="user"]');
    expect(userRoleAfter).toBe(userRoleBefore);
    expect(userRoleAfter?.parentElement).toBe(blockWrapperBefore);

    // Once the run finishes and editing is unlocked, clicking the edit button
    // passes the worker's persisted UUID (never the optimistic id).
    await waitFor(() => {
      expect(screen.getByTestId("edit-user-message")).toBeDefined();
    });
    screen.getByTestId("edit-user-message").click();
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledWith(workerUuid);
  });

  it("reconciles a Message Edit with a fresh worker UUID (never reusing branchFromMessageId) without remounting the bubble", async () => {
    snapshotHandler = () => ({
      messages: [
        { id: "u1", role: "user", content: "first question" },
        { id: "a1", role: "assistant", content: "answer one" },
        { id: "u2", role: "user", content: "second question" },
        { id: "a2", role: "assistant", content: "answer two" },
      ],
      cursor: { epoch: "e1", seq: 4 },
      running: false,
    });

    let activeStream: ControllableSse | null = null;
    runHandler = (request) => {
      activeStream = makeControllableSse(request.signal);
      return activeStream.response;
    };

    const onEdit = vi.fn();
    const { container } = render(
      <ConversationHarness onEditUserMessage={onEdit} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("message-ids").textContent).toBe("u1,a1,u2,a2"),
    );

    // Edit u2: abandoned branch disappears and the rewritten bubble renders
    // under a fresh optimistic-... id (not "u2").
    act(() => {
      screen.getByTestId("send-edit").click();
    });

    await waitFor(() => {
      const ids = screen.getByTestId("message-ids").textContent!.split(",");
      expect(ids).toHaveLength(3);
      expect(ids[2]).toMatch(/^optimistic-/);
    });
    const optimisticId = screen.getByTestId("message-ids").textContent!.split(",")[2]!;
    expect(optimisticId).not.toBe("u2");

    const userBubblesBefore = container.querySelectorAll('[data-role="user"]');
    expect(userBubblesBefore).toHaveLength(2);
    const editedBubbleBefore = userBubblesBefore[1]!;
    expect(editedBubbleBefore.textContent).toContain("edited second question");

    // Worker rewinds and mints a brand-new UUID for the edited message.
    const newWorkerUuid = "22222222-2222-4222-8222-222222222222";
    act(() => {
      activeStream!.push({ type: "RUN_STARTED", threadId: "s1", runId: "r2" });
      activeStream!.push({
        type: "MESSAGES_SNAPSHOT",
        messages: [
          { id: "u1", role: "user", content: "first question" },
          { id: "a1", role: "assistant", content: "answer one" },
          { id: newWorkerUuid, role: "user", content: "edited second question" },
        ],
      });
      activeStream!.push({ type: "RUN_FINISHED", threadId: "s1", runId: "r2" });
      activeStream!.close();
    });

    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe(
        `u1,a1,${newWorkerUuid}`,
      );
    });
    expect(JSON.parse(screen.getByTestId("render-keys").textContent!)).toEqual([
      [newWorkerUuid, optimisticId],
    ]);

    // Same DOM instance: the edited bubble did not remount when its id changed.
    const userBubblesAfter = container.querySelectorAll('[data-role="user"]');
    expect(userBubblesAfter).toHaveLength(2);
    expect(userBubblesAfter[1]).toBe(editedBubbleBefore);

    // Edit callback on the second user bubble now receives the new worker UUID.
    await waitFor(() => {
      expect(screen.getAllByTestId("edit-user-message")).toHaveLength(2);
    });
    screen.getAllByTestId("edit-user-message")[1]!.click();
    expect(onEdit).toHaveBeenCalledWith(newWorkerUuid);
  });

  it("clears pendingOptimisticIdRef on send failure so a subsequent MESSAGES_SNAPSHOT does not cross-bind", async () => {
    snapshotHandler = () => ({
      messages: [{ id: "u1", role: "user", content: "existing" }],
      cursor: { epoch: "e1", seq: 2 },
      running: false,
    });
    let failStream!: () => void;
    runHandler = () => {
      // Simulate a mid-stream transport failure after RUN_STARTED so the
      // session legitimately stays reconnectable while onRunFailed clears
      // pendingOptimisticIdRef. (A pre-stream HTTP 500 clears
      // shouldReconnectRef and does not reconnect on visibility:visible.)
      const encoder = new TextEncoder();
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      failStream = () => {
        // Malformed SSE frame triggers a real parse failure inside
        // @ag-ui/client after RUN_STARTED (calling onRunFailed) without
        // leaving an unhandled MSW ReadableStream controller rejection.
        streamController.enqueue(encoder.encode("data: {not-valid-json\n\n"));
        streamController.close();
      };
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "RUN_STARTED", threadId: "s1", runId: "r-fail" })}\n\n`,
              ),
            );
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
    connectHandler = () =>
      makeSseResponse([
        { type: "RUN_STARTED", threadId: "s1", runId: "c1" },
        {
          type: "MESSAGES_SNAPSHOT",
          messages: [
            { id: "u1", role: "user", content: "existing" },
            { id: "other-turn-user", role: "user", content: "unrelated prompt" },
          ],
        },
        { type: "RUN_FINISHED", threadId: "s1", runId: "c1" },
      ]);

    const latestMap = { current: new Map<string, string>() as ReadonlyMap<string, string> };
    render(<ConversationHarness latestRenderKeyMap={latestMap} />);
    await waitFor(() =>
      expect(screen.getByTestId("message-ids").textContent).toBe("u1"),
    );

    // Trigger a send that fails mid-stream after RUN_STARTED (runs onRunFailed + catch).
    await act(async () => {
      screen.getByTestId("send-normal").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toMatch(/optimistic-/);
    });
    await waitFor(() => expect(failStream).toBeDefined());
    await act(async () => {
      failStream();
    });

    // A later reconnect delivers a MESSAGES_SNAPSHOT ending in a user message.
    // Because pendingOptimisticIdRef was cleared on failure, it must NOT bind.
    act(() => {
      setVisibility("visible");
    });

    await waitFor(() => expect(connectCalls.length).toBeGreaterThanOrEqual(1));
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe(
        "u1,other-turn-user",
      );
    });
    expect(latestMap.current.size).toBe(0);
  });

  it("clears pendingOptimisticIdRef when loadSnapshot() runs before RUN_STARTED", async () => {
    let loadCount = 0;
    snapshotHandler = () => {
      loadCount += 1;
      if (loadCount === 1) {
        return { messages: [], cursor: null, running: false };
      }
      return {
        messages: [],
        cursor: { epoch: "e1", seq: 1 },
        running: true,
      };
    };
    runHandler = (request) => makeControllableSse(request.signal).response;
    connectHandler = () =>
      makeSseResponse([
        { type: "RUN_STARTED", threadId: "s1", runId: "c2" },
        {
          type: "MESSAGES_SNAPSHOT",
          messages: [
            { id: "reloaded-user-uuid", role: "user", content: "reloaded prompt" },
          ],
        },
        { type: "RUN_FINISHED", threadId: "s1", runId: "c2" },
      ]);

    const latestMap = { current: new Map<string, string>() as ReadonlyMap<string, string> };
    render(<ConversationHarness latestRenderKeyMap={latestMap} />);
    await waitFor(() => expect(snapshotCalls).toEqual(["s1"]));

    // Send while cursor is still null, then trigger loadSnapshot() directly via
    // window focus before RUN_STARTED arrives (no local abort occurred, so
    // loadSnapshot() itself is responsible for clearing pendingOptimisticIdRef).
    act(() => {
      screen.getByTestId("send-normal").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toMatch(/^optimistic-/);
    });

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(snapshotCalls).toEqual(["s1", "s1"]));
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe(
        "reloaded-user-uuid",
      );
    });
    expect(latestMap.current.size).toBe(0);
  });

  it("clears pendingOptimisticIdRef when hiding the tab before RUN_STARTED aborts the stream", async () => {
    snapshotHandler = () => ({
      messages: [{ id: "u1", role: "user", content: "existing" }],
      cursor: { epoch: "e1", seq: 1 },
      running: false,
    });
    runHandler = (request) => makeControllableSse(request.signal).response;
    connectHandler = () =>
      makeSseResponse([
        { type: "RUN_STARTED", threadId: "s1", runId: "c-resume" },
        {
          type: "MESSAGES_SNAPSHOT",
          messages: [
            { id: "u1", role: "user", content: "existing" },
            { id: "resumed-user-uuid", role: "user", content: "from worker replay" },
          ],
        },
        { type: "RUN_FINISHED", threadId: "s1", runId: "c-resume" },
      ]);

    const latestMap = { current: new Map<string, string>() as ReadonlyMap<string, string> };
    render(<ConversationHarness latestRenderKeyMap={latestMap} />);
    await waitFor(() =>
      expect(screen.getByTestId("message-ids").textContent).toBe("u1"),
    );

    act(() => {
      screen.getByTestId("send-normal").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toMatch(/^u1,optimistic-/);
    });

    // Hide the tab before RUN_STARTED (aborts the POST stream), then return.
    act(() => {
      setVisibility("hidden");
    });
    act(() => {
      setVisibility("visible");
    });

    await waitFor(() => expect(connectCalls.length).toBeGreaterThanOrEqual(1));
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe(
        "u1,resumed-user-uuid",
      );
    });
    expect(latestMap.current.size).toBe(0);
  });

  it("resets renderKeyByMessageId and pendingOptimisticIdRef when sessionId changes", async () => {
    snapshotHandler = (id) => {
      if (id === "s1") {
        return { messages: [], cursor: null, running: false };
      }
      return {
        messages: [],
        cursor: { epoch: "e2", seq: 1 },
        running: true,
      };
    };

    let runCall = 0;
    runHandler = (request) => {
      runCall += 1;
      if (runCall === 1) {
        return makeSseResponse([
          { type: "RUN_STARTED", threadId: "s1", runId: "r1" },
          {
            type: "MESSAGES_SNAPSHOT",
            messages: [
              { id: "s1-worker-u1", role: "user", content: "hello from user" },
            ],
          },
          { type: "RUN_FINISHED", threadId: "s1", runId: "r1" },
        ]);
      }
      // Second send in s1 hangs before RUN_STARTED so pendingOptimisticIdRef is armed.
      return makeControllableSse(request.signal).response;
    };

    connectHandler = () =>
      makeSseResponse([
        { type: "RUN_STARTED", threadId: "s2", runId: "c-s2" },
        {
          type: "MESSAGES_SNAPSHOT",
          messages: [
            { id: "s2-worker-u1", role: "user", content: "session two message" },
          ],
        },
        { type: "RUN_FINISHED", threadId: "s2", runId: "c-s2" },
      ]);

    const latestMap = { current: new Map<string, string>() as ReadonlyMap<string, string> };
    const { rerender } = render(
      <ConversationHarness sessionId="s1" latestRenderKeyMap={latestMap} />,
    );
    await waitFor(() => expect(snapshotCalls).toEqual(["s1"]));

    // Turn 1 in s1 reconciles and populates renderKeyByMessageId.
    act(() => {
      screen.getByTestId("send-normal").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe("s1-worker-u1");
    });
    expect(latestMap.current.has("s1-worker-u1")).toBe(true);

    // Turn 2 in s1 arms pendingOptimisticIdRef before switching sessions.
    act(() => {
      screen.getByTestId("send-normal").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toMatch(
        /^s1-worker-u1,optimistic-/,
      );
    });

    // Switch to s2 before s1 receives RUN_STARTED.
    rerender(
      <ConversationHarness sessionId="s2" latestRenderKeyMap={latestMap} />,
    );

    await waitFor(() => expect(snapshotCalls).toEqual(["s1", "s2"]));
    await waitFor(() => {
      expect(screen.getByTestId("message-ids").textContent).toBe("s2-worker-u1");
    });

    // Both the previous session's renderKeyByMessageId and pendingOptimisticIdRef
    // were cleared: s2 has no entries from s1 and did not cross-bind s2-worker-u1.
    expect(latestMap.current.size).toBe(0);
    expect(latestMap.current.has("s1-worker-u1")).toBe(false);
    expect(latestMap.current.has("s2-worker-u1")).toBe(false);
  });
});
