import { http, HttpResponse } from "msw";
import type { SetupServerApi } from "msw/node";
import { vi } from "vitest";
import { setupMswServer } from "./msw-server";
import type { SessionSnapshot } from "@/lib/features/code/types";
import type { PendingComment } from "@/lib/features/code/pending-comments/types";

type JsonObject = Record<string, unknown>;

export function makeSseResponse(events: object[]): Response {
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

export function makeHangingSseResponse(events: object[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

export interface ControllableSse {
  response: Response;
  push: (event: object) => void;
  close: () => void;
}

export function makeControllableSse(signal?: AbortSignal | null): ControllableSse {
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
      streamController.enqueue(
        encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
      );
    },
    close() {
      if (closed) return;
      closed = true;
      streamController.close();
    },
  };
}

export interface AgentCodeChatRequests {
  snapshot: string[];
  run: JsonObject[];
  connect: JsonObject[];
  followUp: JsonObject[];
  clearQueue: JsonObject[];
  steer: JsonObject[];
  cancel: JsonObject[];
  trace: JsonObject[];
  refine: JsonObject[];
  promptResolve: Array<{ sessionId: string; body: JsonObject }>;
  resolveThread: Array<{
    sessionId: string;
    threadId: string;
    body: JsonObject;
  }>;
}

export type ResponseFactory = () => Response | Promise<Response>;

export interface AgentCodeChatSeam {
  server: SetupServerApi;
  requests: AgentCodeChatRequests;
  snapshot: SessionSnapshot | ResponseFactory;
  runResponse: ResponseFactory;
  connectResponse: ResponseFactory;
  followUpResponse: ResponseFactory;
  clearQueueResponse: ResponseFactory;
  steerResponse: ResponseFactory;
  cancelResponse: ResponseFactory;
  refineResponse: ResponseFactory;
  promptResolveResponse: ResponseFactory;
  resolveThreadResponse: (params: {
    sessionId: string;
    threadId: string;
    body: JsonObject;
  }) => Response | Promise<Response>;
  reset(): void;
}

const DEFAULT_SNAPSHOT: SessionSnapshot = {
  messages: [],
  cursor: null,
  running: false,
};

const defaultRunResponse: ResponseFactory = () =>
  makeSseResponse([
    { type: "RUN_STARTED", threadId: "s", runId: "r" },
    { type: "RUN_FINISHED", threadId: "s", runId: "r" },
  ]);

const defaultConnectResponse: ResponseFactory = () =>
  makeHangingSseResponse([
    { type: "RUN_STARTED", threadId: "s", runId: "connect-r" },
  ]);

const defaultFollowUpResponse: ResponseFactory = () =>
  HttpResponse.json({
    queued: true,
    pending: { steering: [], followUp: [] },
  });

const defaultClearQueueResponse: ResponseFactory = () =>
  HttpResponse.json({ cleared: true });

const defaultSteerResponse: ResponseFactory = () =>
  HttpResponse.json({ queued: true });

const defaultCancelResponse: ResponseFactory = () =>
  HttpResponse.json({
    cancelled: true,
    cleared: { steering: [], followUp: [] },
  });

const defaultRefineResponse: ResponseFactory = () =>
  HttpResponse.json({ text: "refined text" });

const defaultPromptResolveResponse: ResponseFactory = () =>
  HttpResponse.json({ text: "resolved text" });

const defaultResolveThreadResponse = ({
  threadId,
  body,
}: {
  threadId: string;
  body: JsonObject;
}) =>
  HttpResponse.json({
    threadId,
    resolved: Boolean(body.resolved),
  });

/**
 * Installs the Coding Agent BFF seam for `AgentCodeChat` suites with MSW.
 *
 * The component, `useCodingAgent` and the real session store run unchanged;
 * only the HTTP routes under `/api/agent/code/**` (plus the refiner route) are
 * answered here. Each test can override one response factory or handler and
 * audit the requests captured in `requests`.
 */
export function setupAgentCodeChatSeam(): AgentCodeChatSeam {
  const requests: AgentCodeChatRequests = {
    snapshot: [],
    run: [],
    connect: [],
    followUp: [],
    clearQueue: [],
    steer: [],
    cancel: [],
    trace: [],
    refine: [],
    promptResolve: [],
    resolveThread: [],
  };

  const seam: AgentCodeChatSeam = {
    server: undefined as unknown as SetupServerApi,
    requests,
    snapshot: DEFAULT_SNAPSHOT,
    runResponse: defaultRunResponse,
    connectResponse: defaultConnectResponse,
    followUpResponse: defaultFollowUpResponse,
    clearQueueResponse: defaultClearQueueResponse,
    steerResponse: defaultSteerResponse,
    cancelResponse: defaultCancelResponse,
    refineResponse: defaultRefineResponse,
    promptResolveResponse: defaultPromptResolveResponse,
    resolveThreadResponse: defaultResolveThreadResponse,
    reset() {
      for (const key of Object.keys(requests) as Array<keyof AgentCodeChatRequests>) {
        (requests[key] as unknown[]).length = 0;
      }
      seam.snapshot = DEFAULT_SNAPSHOT;
      seam.runResponse = defaultRunResponse;
      seam.connectResponse = defaultConnectResponse;
      seam.followUpResponse = defaultFollowUpResponse;
      seam.clearQueueResponse = defaultClearQueueResponse;
      seam.steerResponse = defaultSteerResponse;
      seam.cancelResponse = defaultCancelResponse;
      seam.refineResponse = defaultRefineResponse;
      seam.promptResolveResponse = defaultPromptResolveResponse;
      seam.resolveThreadResponse = defaultResolveThreadResponse;
    },
  };

  seam.server = setupMswServer(
    http.get("*/api/agent/code/sessions/:sessionId/snapshot", async ({ params }) => {
      requests.snapshot.push(String(params.sessionId));
      return typeof seam.snapshot === "function"
        ? await seam.snapshot()
        : HttpResponse.json(seam.snapshot);
    }),
    http.post("*/api/agent/code", async ({ request }) => {
      requests.run.push((await request.json()) as JsonObject);
      return seam.runResponse();
    }),
    http.post("*/api/agent/code/connect", async ({ request }) => {
      requests.connect.push((await request.json()) as JsonObject);
      return seam.connectResponse();
    }),
    http.post("*/api/agent/code/follow-up", async ({ request }) => {
      requests.followUp.push((await request.json()) as JsonObject);
      return seam.followUpResponse();
    }),
    http.post("*/api/agent/code/clear-queue", async ({ request }) => {
      requests.clearQueue.push((await request.json()) as JsonObject);
      return seam.clearQueueResponse();
    }),
    http.post("*/api/agent/code/steer", async ({ request }) => {
      requests.steer.push((await request.json()) as JsonObject);
      return seam.steerResponse();
    }),
    http.post("*/api/agent/code/cancel", async ({ request }) => {
      requests.cancel.push((await request.json()) as JsonObject);
      return seam.cancelResponse();
    }),
    http.post("*/api/agent/code/trace", async ({ request }) => {
      requests.trace.push((await request.json()) as JsonObject);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("*/api/refine-prompt", async ({ request }) => {
      requests.refine.push((await request.json()) as JsonObject);
      return seam.refineResponse();
    }),
    http.post(
      "*/api/agent/code/sessions/:sessionId/prompts/resolve",
      async ({ request, params }) => {
        requests.promptResolve.push({
          sessionId: String(params.sessionId),
          body: (await request.json()) as JsonObject,
        });
        return seam.promptResolveResponse();
      },
    ),
    http.post(
      "*/api/agent/code/sessions/:sessionId/comment-threads/:threadId/resolve",
      async ({ request, params }) => {
        const sessionId = String(params.sessionId);
        const threadId = String(params.threadId);
        const body = (await request.json()) as JsonObject;
        requests.resolveThread.push({ sessionId, threadId, body });
        return seam.resolveThreadResponse({ sessionId, threadId, body });
      },
    ),
  );

  return seam;
}

export function seedPendingComments(
  sessionId: string,
  comments: PendingComment[],
): void {
  window.localStorage.setItem(
    `coding-agent:comments:${sessionId}`,
    JSON.stringify(comments),
  );
}

/**
 * Shared `vi.mock` factories for the app-environment modules that
 * `AgentCodeChat`'s transcript shells import. Vitest hoists `vi.mock`, so
 * suites keep the literal registration but use an async factory that imports
 * this helper at execution time instead of capturing a module-scope binding.
 * Importing this helper has no side effects and does not mock anything
 * globally for other suites.
 */
export function mockNextNavigation() {
  return { useRouter: () => ({ push: vi.fn() }) };
}

export function mockAppProviders() {
  return {
    useSidebarContext: () => ({
      showSidebar: false,
      setShowSidebar: () => {},
      toggleSidebar: () => {},
    }),
  };
}

export function mockAppThemeActions() {
  return { updateTheme: vi.fn() };
}

/** jsdom does not expose the CSS global the Textarea autosize effect probes. */
export function stubCssSupport(): void {
  vi.stubGlobal("CSS", { supports: () => true });
}
