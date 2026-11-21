/**
 * MSW adapter of the Worker testing toolkit.
 *
 * This is the ONLY module of the toolkit that knows about MSW: it renders the
 * scenario dispatcher through `msw`'s `http.*` handlers. The toolkit never
 * starts interception nor registers test-runner hooks — the consumer owns
 * `setupServer(createWorkerHandlers(scenario.handle))` (listen, reset, close).
 *
 * `renderMswResponse` is exported so a consumer that needs a condition a
 * scenario deliberately cannot express (a transport-level failure, a stream it
 * wants to observe being cancelled) can add one ad-hoc handler and delegate
 * every other RPC to the scenario.
 *
 * Never import `node:http` from here: the module is loaded by jsdom workers.
 */

import { HttpResponse, http, type RequestHandler } from "msw";
import { NDJSON_CONTENT_TYPE, RPC_PATH } from "./fixtures";
import type {
  WorkerScenarioDispatch,
  WorkerScenarioRequest,
  WorkerScenarioResult,
  WorkerStreamFrame,
} from "./types";

/**
 * Renders ndjson frames as a real stream so the scenario's `delayMs` pacing
 * reaches the consumer frame by frame. Frames are pulled one at a time, so a
 * consumer that cancels (a detached turn, a closed tab) stops the pacing at
 * once instead of waiting for the next frame, and `onCancel` reports it.
 */
function ndjsonStream(
  frames: readonly WorkerStreamFrame[],
  onCancel?: () => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  let cancelled = false;
  let settleWait: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const frame = frames[index];
      if (!frame) {
        controller.close();
        return;
      }
      index += 1;

      if ((frame.delayMs ?? 0) > 0) {
        await new Promise<void>((resolve) => {
          settleWait = resolve;
          timer = setTimeout(resolve, frame.delayMs);
        });
        settleWait = undefined;
        timer = undefined;
      }

      if (cancelled) return;
      controller.enqueue(encoder.encode(frame.text));
    },
    cancel() {
      cancelled = true;
      onCancel?.();
      clearTimeout(timer);
      // Settle the in-flight wait so the pull returns instead of staying
      // pending until the pacing would have elapsed.
      settleWait?.();
    },
  });
}

/** Turns a transport-neutral scenario result into the `Response` MSW answers. */
export function renderMswResponse(result: WorkerScenarioResult): Response {
  switch (result.kind) {
    case "json":
      return new HttpResponse(JSON.stringify(result.body), {
        status: result.status,
        headers: result.headers,
      });
    case "text":
      return new HttpResponse(result.body, {
        status: result.status,
        headers: result.headers,
      });
    case "stream":
      // Always a real stream, paced or not: one rendering path, so a consumer
      // behaves the same whatever the scenario's timing, and `onCancel` is
      // reported for every streamed reply.
      return new HttpResponse(ndjsonStream(result.frames, result.onCancel), {
        status: result.status,
        headers: { ...result.headers, "Content-Type": NDJSON_CONTENT_TYPE },
      });
  }
}

async function toScenarioRequest(request: Request): Promise<WorkerScenarioRequest> {
  const url = new URL(request.url);
  return {
    method: request.method,
    path: url.pathname,
    headers: Object.fromEntries(request.headers.entries()),
    body: await request.text(),
  };
}

/**
 * Wraps a scenario dispatcher in MSW handlers. Scoped to the worker's only
 * route on purpose: another route of the same test file (the Model Gateway's
 * `/v1/*`, a page fetch) is never captured by the worker's catch-all.
 */
export function createWorkerHandlers(
  dispatch: WorkerScenarioDispatch,
): RequestHandler[] {
  const resolver = async ({ request }: { request: Request }): Promise<Response> => {
    return renderMswResponse(await dispatch(await toScenarioRequest(request)));
  };

  return [http.post(`*${RPC_PATH}`, resolver)];
}
