import {
  EventType,
  type AgentSubscriber,
  type BaseEvent,
  type Message,
  type RunAgentParameters,
} from "@ag-ui/client";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  createCodingAgentSessionStore,
  type CodingAgentTransport,
  type PageDocumentTarget,
  type PageWindowTarget,
} from "@/lib/features/code/coding-agent-session-store";

class FakeTransport implements CodingAgentTransport {
  messages: Message[] = [];
  isRunning = false;
  subscribers: AgentSubscriber[] = [];
  connectAgent = vi.fn(
    async (_parameters?: RunAgentParameters, _subscriber?: AgentSubscriber) => ({}),
  );
  runAgent = vi.fn(
    async (_parameters?: RunAgentParameters, _subscriber?: AgentSubscriber) => ({}),
  );
  detachActiveRun = vi.fn(async () => {});
  abortRun = vi.fn(() => {});
  unsubscribeCalls = 0;

  subscribe(subscriber: AgentSubscriber) {
    this.subscribers.push(subscriber);
    return {
      unsubscribe: () => {
        this.unsubscribeCalls += 1;
        this.subscribers = this.subscribers.filter((s) => s !== subscriber);
      },
    };
  }

  setMessages(messages: Message[]) {
    this.messages = [...messages];
  }

  addMessage(message: Message) {
    this.messages = [...this.messages, message];
  }

  emit(event: BaseEvent) {
    for (const subscriber of [...this.subscribers]) {
      subscriber.onEvent?.({
        event,
        messages: this.messages,
        state: {},
        agent: this as never,
        input: {} as never,
      });
    }
  }
}

class FakeTarget {
  listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  addEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
    },
  ) as unknown as PageWindowTarget["addEventListener"];
  removeEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      this.listeners.get(type)?.delete(listener);
    },
  ) as unknown as PageWindowTarget["removeEventListener"];

  listenerCount(type?: string): number {
    if (type) return this.listeners.get(type)?.size ?? 0;
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }

  dispatch(type: string) {
    const event = new Event(type);
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  }
}

class FakeDocument extends FakeTarget {
  visibilityState = "visible";
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return handler(url, init);
    },
  );
  return { fetchImpl: fetchMock as unknown as typeof fetch, fetchMock };
}

const cursorEvent = (
  epoch: string,
  seq: number,
  terminal = false,
): BaseEvent =>
  ({
    type: EventType.CUSTOM,
    name: "coding_agent_cursor",
    value: { epoch, seq, terminal },
  }) as BaseEvent;

function seedSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    messages: [] as Message[],
    cursor: null,
    running: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createCodingAgentSessionStore (node, fake transport)", () => {
  it("never opens the agent subscription or page listeners before start (SSR)", () => {
    const transport = new FakeTransport();
    const fetchMock = vi.fn();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          messages: [{ id: "u1", role: "user", content: "seeded" }],
        }),
      },
      { transport, fetch: fetchMock as unknown as typeof fetch },
    );

    expect(transport.subscribers).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.getSnapshot().messages).toHaveLength(1);
    expect(store.getServerSnapshot().messages).toHaveLength(1);
  });

  it("start is idempotent and reentrant across stop (StrictMode start → stop → start)", () => {
    const transport = new FakeTransport();
    const documentTarget = new FakeDocument();
    const windowTarget = new FakeTarget();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      {
        transport,
        document: documentTarget as unknown as PageDocumentTarget,
        window: windowTarget as unknown as PageWindowTarget,
      },
    );

    const stopFirst = store.start();
    const stopDuplicate = store.start();
    expect(stopDuplicate).toBe(stopFirst);
    expect(transport.subscribers).toHaveLength(1);
    expect(documentTarget.listenerCount()).toBe(3);
    expect(windowTarget.listenerCount()).toBe(4);

    stopFirst();
    stopFirst();
    expect(transport.subscribers).toHaveLength(0);
    expect(documentTarget.listenerCount()).toBe(0);
    expect(windowTarget.listenerCount()).toBe(0);
    expect(transport.abortRun).toHaveBeenCalledTimes(1);

    const listener = vi.fn();
    store.subscribe(listener);
    const stopSecond = store.start();
    expect(transport.subscribers).toHaveLength(1);
    expect(documentTarget.listenerCount()).toBe(3);
    expect(windowTarget.listenerCount()).toBe(4);

    transport.emit({
      type: EventType.RUN_STARTED,
      threadId: "s",
      runId: "r",
    } as BaseEvent);
    expect(listener).toHaveBeenCalled();
    expect(store.getSnapshot().isRunning).toBe(true);

    stopSecond();
    expect(transport.subscribers).toHaveLength(0);
    const abortCalls = transport.abortRun.mock.calls.length;
    stopSecond();
    stopSecond();
    expect(transport.abortRun).toHaveBeenCalledTimes(abortCalls);
  });

  it("reentrant start after a cursor advance reconnects from the live cursor", async () => {
    const transport = new FakeTransport();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 1 },
          running: true,
        }),
      },
      { transport },
    );

    const stopFirst = store.start();
    await vi.waitFor(() =>
      expect(transport.connectAgent).toHaveBeenCalledTimes(1),
    );
    transport.emit(cursorEvent("e1", 7));
    stopFirst();

    const stopSecond = store.start();
    await vi.waitFor(() =>
      expect(transport.connectAgent).toHaveBeenCalledTimes(2),
    );
    expect(transport.connectAgent.mock.calls[1]![0]?.forwardedProps).toEqual({
      afterSeq: 7,
      epoch: "e1",
    });
    stopSecond();
  });

  it("reentrant start does not reconnect after shouldReconnect becomes false", async () => {
    const transport = new FakeTransport();
    const fetchMock = vi.fn();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 1 },
          running: true,
        }),
      },
      { transport, fetch: fetchMock as unknown as typeof fetch },
    );

    const stopFirst = store.start();
    await vi.waitFor(() =>
      expect(transport.connectAgent).toHaveBeenCalledTimes(1),
    );
    transport.emit({
      type: EventType.RUN_FINISHED,
      threadId: "s",
      runId: "r",
    } as BaseEvent);
    expect(store.getSnapshot().isRunning).toBe(false);
    stopFirst();

    const stopSecond = store.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transport.connectAgent).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    stopSecond();
  });

  it("reentrant start reconnects an active new turn from the live cursor", async () => {
    const transport = new FakeTransport();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 2 },
          running: false,
        }),
      },
      { transport },
    );

    const stopFirst = store.start();
    expect(transport.connectAgent).not.toHaveBeenCalled();

    expect(await store.sendMessage("hello")).toEqual({ accepted: true });
    transport.emit(cursorEvent("e1", 6));
    stopFirst();

    const stopSecond = store.start();
    await vi.waitFor(() =>
      expect(transport.connectAgent).toHaveBeenCalledTimes(1),
    );
    expect(transport.connectAgent.mock.calls[0]![0]?.forwardedProps).toEqual({
      afterSeq: 6,
      epoch: "e1",
    });
    stopSecond();
  });

  it("emits zero times for a cursor-only event and keeps the snapshot reference stable", () => {
    const transport = new FakeTransport();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );
    const listener = vi.fn();
    store.subscribe(listener);
    const stop = store.start();

    const before = store.getSnapshot();
    transport.emit(cursorEvent("e1", 7));
    transport.emit(cursorEvent("e1", 8, true));

    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(before);
    stop();
  });

  it("cuts the stream on hide, ignores the local abort RUN_ERROR, and reconnects from the latest cursor", async () => {
    const transport = new FakeTransport();
    const documentTarget = new FakeDocument();
    const windowTarget = new FakeTarget();
    let resolveFirstConnect!: () => void;
    transport.connectAgent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstConnect = () => resolve({});
        }),
    );
    transport.abortRun.mockImplementationOnce(() => {
      transport.emit({
        type: EventType.RUN_ERROR,
        code: "abort",
        message: "BodyStreamBuffer was aborted",
      } as BaseEvent);
      resolveFirstConnect();
    });

    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 1 },
          running: true,
        }),
      },
      {
        transport,
        document: documentTarget as unknown as PageDocumentTarget,
        window: windowTarget as unknown as PageWindowTarget,
      },
    );
    const stop = store.start();
    await vi.waitFor(() => expect(transport.connectAgent).toHaveBeenCalledTimes(1));

    documentTarget.visibilityState = "hidden";
    documentTarget.dispatch("visibilitychange");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(transport.abortRun).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().isRunning).toBe(true);
    expect(store.getSnapshot().error).toBeNull();

    transport.emit(cursorEvent("e1", 7));

    documentTarget.visibilityState = "visible";
    documentTarget.dispatch("visibilitychange");

    await vi.waitFor(() => expect(transport.connectAgent).toHaveBeenCalledTimes(2));
    const secondCall = transport.connectAgent.mock.calls[1]![0];
    expect(secondCall?.forwardedProps).toEqual({
      afterSeq: 7,
      epoch: "e1",
    });
    stop();
  });

  it("recovers from a 409 cursor reset by loading the snapshot and reconnecting from its cursor", async () => {
    const transport = new FakeTransport();
    transport.connectAgent.mockRejectedValueOnce(
      new Error("Cursor reset required"),
    );
    const { fetchImpl, fetchMock } = makeFetch((url) => {
      if (url === "/api/agent/code/sessions/s1/snapshot") {
        return jsonResponse({
          messages: [{ id: "u1", role: "user", content: "from snapshot" }],
          cursor: { epoch: "e2", seq: 9 },
          running: true,
        });
      }
      return new Response(null, { status: 404 });
    });

    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s1",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 1 },
          running: true,
        }),
      },
      { transport, fetch: fetchImpl },
    );
    const stop = store.start();

    await vi.waitFor(() => expect(transport.connectAgent).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/code/sessions/s1/snapshot",
    );
    expect(transport.connectAgent.mock.calls[1]![0]?.forwardedProps).toEqual({
      afterSeq: 9,
      epoch: "e2",
    });
    expect(store.getSnapshot().messages).toEqual([
      { id: "u1", role: "user", content: "from snapshot" },
    ]);
    expect(store.getSnapshot().isLoading).toBe(false);
    stop();
  });

  it("retries connect with exponential backoff then surfaces the error after 4 attempts", async () => {
    const transport = new FakeTransport();
    transport.connectAgent.mockRejectedValue(new Error("connection refused"));
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 1 },
          running: true,
        }),
      },
      { transport },
    );

    vi.useFakeTimers();
    try {
      const stop = store.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.connectAgent).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(300);
      expect(transport.connectAgent).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(600);
      expect(transport.connectAgent).toHaveBeenCalledTimes(3);

      await vi.advanceTimersByTimeAsync(1200);
      expect(transport.connectAgent).toHaveBeenCalledTimes(4);

      expect(store.getSnapshot().error).toBe("connection refused");
      expect(store.getSnapshot().isRunning).toBe(false);
      expect(store.getSnapshot().status).toEqual({ kind: "idle" });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps commands inert in readonly mode while connect and stream still work", async () => {
    const transport = new FakeTransport();
    const { fetchImpl, fetchMock } = makeFetch(() =>
      jsonResponse({ messages: [], cursor: null, running: false }),
    );
    const store = createCodingAgentSessionStore(
      {
        mode: "readonly",
        project: "p",
        sessionId: "s",
        initialSnapshot: seedSnapshot({
          cursor: { epoch: "e1", seq: 1 },
          running: true,
        }),
      },
      { transport, fetch: fetchImpl },
    );

    const stop = store.start();
    await vi.waitFor(() => expect(transport.connectAgent).toHaveBeenCalledTimes(1));

    transport.emit({
      type: EventType.RUN_STARTED,
      threadId: "s",
      runId: "r1",
    } as BaseEvent);
    transport.emit({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [{ id: "a1", role: "assistant", content: "from stream" }],
    } as BaseEvent);
    expect(store.getSnapshot().isRunning).toBe(true);
    expect(store.getSnapshot().messages).toEqual([
      { id: "a1", role: "assistant", content: "from stream" },
    ]);

    store.setTurnConfig({ modelId: "m2", thinkingLevel: "high" });
    expect(await store.sendMessage("hello")).toEqual({ accepted: false });
    await store.enqueueFollowUp("queued");
    await store.clearQueue();
    await store.promoteToSteering("steer");
    expect(await store.cancel()).toBeNull();

    expect(transport.runAgent).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.getSnapshot().error).toBeNull();
    stop();
  });

  it("binds the optimistic message id to the worker UUID and reads live TurnConfig", async () => {
    const transport = new FakeTransport();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m1",
        thinkingLevel: null,
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );
    const stop = store.start();
    store.setTurnConfig({ modelId: "m2", thinkingLevel: "high" });

    const accepted = await store.sendMessage("hello");
    expect(accepted).toEqual({ accepted: true });
    const runParameters = transport.runAgent.mock.calls[0]![0];
    expect(runParameters?.context).toContainEqual({
      description: "modelId",
      value: "m2",
    });
    expect(runParameters?.context).toContainEqual({
      description: "thinkingLevel",
      value: "high",
    });

    const optimisticId = store.getSnapshot().messages[0]!.id;
    expect(optimisticId).toMatch(/^optimistic-/);

    transport.emit({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [{ id: "worker-uuid", role: "user", content: "hello" }],
    } as BaseEvent);

    expect(store.getSnapshot().messages).toEqual([
      { id: "worker-uuid", role: "user", content: "hello" },
    ]);
    expect(
      store.getSnapshot().renderKeyByMessageId.get("worker-uuid"),
    ).toBe(optimisticId);

    transport.emit({
      type: EventType.MESSAGES_SNAPSHOT,
      messages: [
        { id: "worker-uuid", role: "user", content: "hello" },
        { id: "another-user", role: "user", content: "later" },
      ],
    } as BaseEvent);
    expect(store.getSnapshot().renderKeyByMessageId.size).toBe(1);
    expect(
      store.getSnapshot().renderKeyByMessageId.has("another-user"),
    ).toBe(false);
    stop();
  });

  it("hydrates commentThreads and activeTurnThreadIds from initialSnapshot and loadSnapshot", async () => {
    const seededThread = {
      id: "t1",
      anchor: {
        kind: "file" as const,
        path: "src/a.ts",
        startLine: 2,
        endLine: 2,
        excerpt: "x",
      },
      resolved: false,
      messages: [
        {
          id: "m1",
          author: "user" as const,
          text: "why?",
          userMessageId: "u1",
          timestamp: 1,
        },
      ],
    };
    const transport = new FakeTransport();
    const seeded = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({
          commentThreads: [seededThread],
          activeTurnThreadIds: ["t1"],
        }),
      },
      { transport },
    );
    expect(seeded.getSnapshot().commentThreads).toEqual([seededThread]);
    expect(seeded.getSnapshot().activeTurnThreadIds).toEqual(["t1"]);
    expect(seeded.getSnapshot().commentTurnUserMessageIdByThreadId).toEqual({
      t1: "u1",
    });

    const loadedThread = {
      ...seededThread,
      id: "t2",
      messages: [
        {
          id: "m2",
          author: "user" as const,
          text: "why?",
          userMessageId: "u2",
          timestamp: 1,
        },
      ],
    };
    const { fetchImpl } = makeFetch((url) => {
      if (url === "/api/agent/code/sessions/s/snapshot") {
        return jsonResponse({
          messages: [],
          cursor: null,
          running: false,
          commentThreads: [loadedThread],
          activeTurnThreadIds: ["t2"],
        });
      }
      return new Response(null, { status: 404 });
    });
    const loaded = createCodingAgentSessionStore(
      { project: "p", sessionId: "s", modelId: "m" },
      { transport: new FakeTransport(), fetch: fetchImpl },
    );
    const stop = loaded.start();
    await vi.waitFor(() =>
      expect(loaded.getSnapshot().commentThreads).toEqual([loadedThread]),
    );
    expect(loaded.getSnapshot().activeTurnThreadIds).toEqual(["t2"]);
    expect(
      loaded.getSnapshot().commentTurnUserMessageIdByThreadId,
    ).toEqual({ t2: "u2" });
    stop();
  });

  it("hydrates toolErrors from snapshot tool messages and keeps rejected calls errored across RUN_STARTED", async () => {
    const rejectedMessages: Message[] = [
      { id: "u1", role: "user", content: "review" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tc-rejected",
            type: "function",
            function: {
              name: "reply_to_comment",
              arguments: JSON.stringify({ threadId: "t1", text: "nope" }),
            },
          },
        ],
      } as Message,
      {
        id: "r1",
        role: "tool",
        toolCallId: "tc-rejected",
        content: "Rejected",
        isError: true,
      } as Message,
    ];
    const transport = new FakeTransport();
    const { fetchImpl } = makeFetch((url) => {
      if (url === "/api/agent/code/sessions/s/snapshot") {
        return jsonResponse({
          messages: rejectedMessages,
          cursor: null,
          running: false,
          commentThreads: [],
          activeTurnThreadIds: [],
        });
      }
      return new Response(null, { status: 404 });
    });
    const store = createCodingAgentSessionStore(
      { project: "p", sessionId: "s", modelId: "m" },
      { transport, fetch: fetchImpl },
    );
    const stop = store.start();
    await vi.waitFor(() =>
      expect(store.getSnapshot().isLoading).toBe(false),
    );
    expect(store.getSnapshot().toolErrors.get("tc-rejected")).toBe(true);

    transport.emit({
      type: EventType.RUN_STARTED,
      threadId: "s",
      runId: "r2",
    } as BaseEvent);
    expect(store.getSnapshot().toolErrors.get("tc-rejected")).toBe(true);
    stop();
  });

  it("forwards structured comments in forwardedProps", async () => {
    const transport = new FakeTransport();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );
    const comments = [
      { threadId: "t1", text: "reply" },
      {
        anchor: {
          kind: "file" as const,
          path: "src/a.ts",
          startLine: 1,
          endLine: 1,
          excerpt: "x",
        },
        text: "new comment",
      },
    ];

    expect(await store.sendMessage("please review", { comments })).toEqual({
      accepted: true,
    });
    expect(transport.runAgent.mock.calls[0]![0]?.forwardedProps).toEqual({
      comments,
    });
  });

  it("rolls back the optimistic message on a normal send rejected before RUN_STARTED", async () => {
    const transport = new FakeTransport();
    transport.runAgent.mockRejectedValueOnce(new Error("HTTP 400: bad comments"));
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );

    const result = await store.sendMessage("hello", {
      comments: [{ threadId: "t1", text: "reply" }],
    });

    expect(result).toEqual({ accepted: false, rejectedBeforeStart: true });
    expect(store.getSnapshot().messages).toEqual([]);
    expect(transport.messages).toEqual([]);
  });

  it("rolls back when the stream emits RUN_ERROR without RUN_STARTED", async () => {
    const transport = new FakeTransport();
    transport.runAgent.mockImplementationOnce(async (_params, subscriber) => {
      const event = {
        type: EventType.RUN_ERROR,
        threadId: "s",
        runId: "r",
        message: "rejected",
      } as BaseEvent;
      transport.emit(event);
      subscriber?.onRunErrorEvent?.({
        event: event as never,
        messages: transport.messages,
        state: {},
        agent: transport as never,
        input: {} as never,
      });
      return {};
    });
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );
    const stop = store.start();

    const result = await store.sendMessage("hello");

    expect(result).toEqual({ accepted: false, rejectedBeforeStart: true });
    expect(store.getSnapshot().messages).toEqual([]);
    expect(store.getSnapshot().error).toBe("rejected");
    stop();
  });

  it("restores displaced messages when a Message Edit is rejected before RUN_STARTED", async () => {
    const history: Message[] = [
      { id: "u1", role: "user", content: "first" },
      { id: "a1", role: "assistant", content: "answer" },
      { id: "u2", role: "user", content: "second" },
    ];
    const transport = new FakeTransport();
    transport.runAgent.mockRejectedValueOnce(new Error("HTTP 409: busy"));
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({ messages: history }),
      },
      { transport },
    );
    store.start();

    const result = await store.sendMessage("edited", {
      branchFromMessageId: "u2",
    });

    expect(result).toEqual({ accepted: false, rejectedBeforeStart: true });
    expect(store.getSnapshot().messages).toEqual(history);
    expect(transport.messages).toEqual(history);
  });

  it("keeps the optimistic message when a run fails after RUN_STARTED", async () => {
    const transport = new FakeTransport();
    transport.runAgent.mockImplementationOnce(async (_params, subscriber) => {
      const event = {
        type: EventType.RUN_STARTED,
        threadId: "s",
        runId: "r",
      } as BaseEvent;
      transport.emit(event);
      subscriber?.onRunStartedEvent?.({
        event: event as never,
        messages: transport.messages,
        state: {},
        agent: transport as never,
        input: {} as never,
      });
      throw new Error("stream cut");
    });
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );

    const result = await store.sendMessage("hello");

    expect(result).toEqual({ accepted: false });
    expect(result.rejectedBeforeStart).toBeFalsy();
    expect(store.getSnapshot().messages).toHaveLength(1);
    expect(store.getSnapshot().messages[0]!.id).toMatch(/^optimistic-/);
    expect(transport.messages).toHaveLength(1);
  });

  it("returns accepted false and keeps the optimistic message on RUN_ERROR after RUN_STARTED", async () => {
    const transport = new FakeTransport();
    transport.runAgent.mockImplementationOnce(async (_params, subscriber) => {
      const started = {
        type: EventType.RUN_STARTED,
        threadId: "s",
        runId: "r",
      } as BaseEvent;
      transport.emit(started);
      subscriber?.onRunStartedEvent?.({
        event: started as never,
        messages: transport.messages,
        state: {},
        agent: transport as never,
        input: {} as never,
      });
      const error = {
        type: EventType.RUN_ERROR,
        threadId: "s",
        runId: "r",
        message: "boom",
      } as BaseEvent;
      transport.emit(error);
      subscriber?.onRunErrorEvent?.({
        event: error as never,
        messages: transport.messages,
        state: {},
        agent: transport as never,
        input: {} as never,
      });
      return {};
    });
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot(),
      },
      { transport },
    );
    const stop = store.start();

    const result = await store.sendMessage("hello", {
      comments: [{ threadId: "t1", text: "reply" }],
    });

    expect(result).toEqual({ accepted: false });
    expect(result.rejectedBeforeStart).toBeFalsy();
    expect(store.getSnapshot().messages).toHaveLength(1);
    expect(store.getSnapshot().messages[0]!.id).toMatch(/^optimistic-/);
    stop();
  });

  it("patches commentThreads on successful resolve and reports failures without mutating", async () => {
    const thread = {
      id: "t1",
      anchor: {
        kind: "file" as const,
        path: "src/a.ts",
        startLine: 1,
        endLine: 1,
        excerpt: "x",
      },
      resolved: false,
      messages: [],
    };
    let mode: "ok" | "conflict" | "throw" = "ok";
    const { fetchImpl, fetchMock } = makeFetch((url, _init) => {
      if (url.endsWith("/comment-threads/t1/resolve")) {
        if (mode === "throw") throw new Error("offline");
        if (mode === "conflict") return new Response("busy", { status: 409 });
        return jsonResponse({ threadId: "t1", resolved: true });
      }
      return new Response(null, { status: 404 });
    });
    const transport = new FakeTransport();
    const store = createCodingAgentSessionStore(
      {
        project: "p",
        sessionId: "s",
        modelId: "m",
        initialSnapshot: seedSnapshot({ commentThreads: [thread] }),
      },
      { transport, fetch: fetchImpl },
    );

    expect(await store.setCommentThreadResolved("t1", true)).toBe(true);
    expect(store.getSnapshot().commentThreads[0]?.resolved).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/code/sessions/s/comment-threads/t1/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ resolved: true }),
      }),
    );

    mode = "conflict";
    expect(await store.setCommentThreadResolved("t1", false)).toBe(false);
    expect(store.getSnapshot().commentThreads[0]?.resolved).toBe(true);

    mode = "throw";
    expect(await store.setCommentThreadResolved("t1", false)).toBe(false);
    expect(store.getSnapshot().commentThreads[0]?.resolved).toBe(true);
  });

  it("keeps setCommentThreadResolved inert in readonly mode", async () => {
    const transport = new FakeTransport();
    const { fetchImpl, fetchMock } = makeFetch(() =>
      jsonResponse({ messages: [], cursor: null, running: false }),
    );
    const store = createCodingAgentSessionStore(
      {
        mode: "readonly",
        project: "p",
        sessionId: "s",
        initialSnapshot: seedSnapshot(),
      },
      { transport, fetch: fetchImpl },
    );

    expect(await store.setCommentThreadResolved("t1", true)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
