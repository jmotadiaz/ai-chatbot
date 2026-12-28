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

    expect(await store.sendMessage("hello")).toBe(true);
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
    expect(await store.sendMessage("hello")).toBe(false);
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
    expect(accepted).toBe(true);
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
});
