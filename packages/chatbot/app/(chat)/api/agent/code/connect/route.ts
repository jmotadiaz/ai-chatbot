import { workerErrorDetails } from "coding-agent/client";
import { RpcErrorCode } from "coding-agent/protocol";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { FileTraceSink, isTracingEnabled, runWithTraceContext, getTraceLogger } from "tracing";
import { withAuth } from "@/lib/features/auth/with-auth/handler";
import { touchSession } from "@/lib/features/code/session-store";
import { openWorkerClient, authorizeCodingAgentSession } from "@/lib/features/code/bridge";
import { workerErrorResponse } from "@/lib/features/code/worker-error-response";
import {
  emitAguiSseEvent,
  relayLoggedAguiNdjsonToSse,
  type RelaySummary,
} from "@/lib/features/code/agui-stream-relay";

export const maxDuration = 240;

export const POST = withAuth(async (user, req) => {
  const body = await req.json();
  const threadId = body.threadId as string;
  const context = (body.context as Array<{ description: string; value: string }>) ?? [];
  const forwardedProps = (body.forwardedProps as Record<string, unknown>) ?? {};

  const project =
    context.find((c) => c.description === "project")?.value ??
    (typeof forwardedProps.project === "string" ? forwardedProps.project : undefined);
  const sessionId =
    context.find((c) => c.description === "sessionId")?.value ??
    (typeof forwardedProps.sessionId === "string" ? forwardedProps.sessionId : undefined) ??
    threadId;
  const parentSessionId =
    context.find((c) => c.description === "parentSessionId")?.value ??
    (typeof forwardedProps.parentSessionId === "string"
      ? forwardedProps.parentSessionId
      : undefined);
  const runId = (body.runId as string | undefined) ?? crypto.randomUUID();
  const afterSeq =
    typeof forwardedProps.afterSeq === "number"
      ? forwardedProps.afterSeq
      : typeof body.afterSeq === "number"
        ? body.afterSeq
        : undefined;
  const epoch =
    typeof forwardedProps.epoch === "string"
      ? forwardedProps.epoch
      : typeof body.epoch === "string"
        ? body.epoch
        : undefined;

  if (!project) {
    return new Response(JSON.stringify({ error: "project is required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (typeof afterSeq !== "number") {
    return new Response(JSON.stringify({ error: "afterSeq is required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!epoch) {
    return new Response(JSON.stringify({ error: "epoch is required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Append to the client-created trace directory instead of truncating it, so
  // client.connect.start stays intact alongside bridge/worker events.
  const sink = isTracingEnabled()
    ? new FileTraceSink({ runId, truncate: false })
    : null;
  await sink?.open();
  let sinkClosed = false;
  const closeSink = async () => {
    if (sinkClosed) return;
    sinkClosed = true;
    await sink?.close();
  };

  try {
    return await runWithTraceContext({ runId, sessionId, sink }, async () => {
      const log = getTraceLogger("bridge");
      log.info("connect.start", { threadId, sessionId, project, afterSeq, epoch });

      // One authorization decision: owner, Subagent of an owned parent, or
      // not found. A session with no DB row is only served through a parent
      // the caller owns, and the client's `project` is never trusted for it.
      const access = await authorizeCodingAgentSession({
        userId: user.id,
        sessionId,
        parentSessionId: typeof parentSessionId === "string" ? parentSessionId : undefined,
      });
      if (access.outcome === "not-found") {
        await closeSink();
        return new Response("Session not found", { status: 404 });
      }
      if (access.outcome === "owner" && access.project !== project) {
        await closeSink();
        return new Response("Session project mismatch", { status: 400 });
      }
      const isSubagentSession = access.outcome === "subagent";

      // Reconnecting a stream must never change the session's model: no
      // modelId is forwarded, so the worker keeps (or restores from the Pi
      // session file) whatever model the session was already using.
      const client = openWorkerClient();
      if (!isSubagentSession) {
        await client.initializeSession({
          userId: user.id,
          sessionId,
          project,
          _traceRunId: runId,
        });

        await touchSession({ userId: user.id, sessionId });
      }

      let workerStream: ReadableStream<Uint8Array>;
      try {
        workerStream = await client.connectToSession({
          sessionId,
          afterSeq,
          epoch,
          parentSessionId: isSubagentSession ? parentSessionId : undefined,
          _traceRunId: runId,
        });
      } catch (err) {
        // A stale cursor epoch is a typed pre-stream failure (ADR 0016): the
        // worker answers `409` before the stream exists, so the code — never the
        // message text — decides the cursor reset. ADR 0007's guarantee.
        if (workerErrorDetails(err).code === RpcErrorCode.CURSOR_EPOCH_MISMATCH) {
          await closeSink();
          return new Response("Cursor reset required", { status: 409 });
        }
        log.error("connect.worker_error", { message: String(err) });
        await closeSink();
        return workerErrorResponse(err);
      }

      const encoder = new TextEncoder();
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const streamStop = log.startTimer("connect.stream_duration", { sessionId });
          let relaySummary: RelaySummary | null = null;
          let closeReason = "reader_done";

          const emitTerminalIfNeeded = () => {
            if (cancelled || relaySummary?.terminalSeen) return;
            emitAguiSseEvent(controller, encoder, {
              type: EventType.RUN_FINISHED,
              threadId: sessionId,
              runId,
              timestamp: Date.now(),
            } as BaseEvent);
          };

          try {
            emitAguiSseEvent(controller, encoder, {
              type: EventType.RUN_STARTED,
              threadId: sessionId,
              runId,
              timestamp: Date.now(),
            } as BaseEvent);

            relaySummary = await relayLoggedAguiNdjsonToSse({
              workerStream,
              controller,
              encoder,
              log,
              onReader: (r) => {
                reader = r;
              },
            });
            emitTerminalIfNeeded();
          } catch (err) {
            closeReason = "error";
            log.error("connect.error", { message: String(err) });
            if (!cancelled) {
              emitAguiSseEvent(controller, encoder, {
                type: EventType.RUN_ERROR,
                threadId: sessionId,
                runId,
                message: String(err),
                timestamp: Date.now(),
              } as BaseEvent);
            }
          } finally {
            streamStop();
            log.info("connect.stream_summary", {
              sessionId,
              afterSeq,
              closeReason,
              relaySummary,
            });
            log.info("connect.close", { sessionId, closeReason });
            try {
              controller.close();
            } catch {
              // The browser may already have closed the HTTP stream.
            }
            await closeSink();
          }
        },
        async cancel() {
          cancelled = true;
          log.info("connect.cancel", { sessionId });
          if (reader) {
            try {
              await reader.cancel();
            } catch (err) {
              log.warn("connect.reader_cancel_failed", { message: String(err) });
            }
          }
          await closeSink();
        },
      });

      req.signal.addEventListener("abort", () => {
        cancelled = true;
        log.info("connect.client_aborted");
        if (reader) {
          reader.cancel().catch((err) => {
            log.warn("connect.reader_cancel_failed", { message: String(err) });
          });
        }
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "X-Trace-Run-Id": runId,
        },
      });
    });
  } catch (err) {
    await closeSink();
    throw err;
  }
});
