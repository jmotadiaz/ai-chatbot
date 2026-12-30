import { EventType, type BaseEvent } from "@ag-ui/client";
import {
  FileTraceSink,
  isTracingEnabled,
  runWithTraceContext,
  getTraceLogger,
} from "tracing";
import { withAuth } from "@/lib/features/auth/with-auth/handler";
import {
  openWorkerClient,
  authorizeCodingAgentSession,
  resolveRunRequest,
} from "@/lib/features/code/bridge";
import { labelFromFirstPrompt } from "@/lib/features/code/session-title";
import {
  emitAguiSseEvent,
  relayLoggedAguiNdjsonToSse,
  type RelaySummary,
} from "@/lib/features/code/agui-stream-relay";
import { touchSession, updateSessionLabel } from "@/lib/features/code/session-store";
import { workerErrorResponse } from "@/lib/features/code/worker-error-response";
import { parseOutgoingComments } from "@/lib/features/code/outgoing-comments";
import {
  promptTextFromContent,
  stripNonTailAttachmentData,
  type RequestMessage,
} from "@/lib/features/code/run-request-messages";

export const maxDuration = 240;

export const POST = withAuth(async (user, req) => {
  const body = await req.json();
  const threadId = body.threadId as string;
  const context =
    (body.context as Array<{ description: string; value: string }>) ?? [];
  const forwardedProps =
    body.forwardedProps && typeof body.forwardedProps === "object"
      ? (body.forwardedProps as Record<string, unknown>)
      : {};
  const forwardedString = (value: unknown): string | undefined =>
    typeof value === "string" ? value : undefined;

  const project =
    context.find((c) => c.description === "project")?.value ??
    forwardedString(forwardedProps.project);
  const sessionId =
    context.find((c) => c.description === "sessionId")?.value ??
    forwardedString(forwardedProps.sessionId) ??
    threadId;
  const modelId =
    context.find((c) => c.description === "modelId")?.value ??
    forwardedString(forwardedProps.modelId);

  if (!modelId) {
    return new Response(
      JSON.stringify({
        error: "modelId is required in context or forwardedProps",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  // The effective thinking level and the catalog-accepted model are decided
  // in one place (`resolveRunRequest`), shared with the detached initial run
  // in `actions.ts`.
  const requestedThinkingLevel =
    context.find((c) => c.description === "thinkingLevel")?.value ??
    forwardedString(forwardedProps.thinkingLevel);
  const { piModelId, thinkingLevel } = await resolveRunRequest({
    modelId,
    requestedThinkingLevel,
  });

  if (!project) {
    return new Response(
      JSON.stringify({
        error: "project is required in context or forwardedProps",
      }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const messages = (Array.isArray(body.messages)
    ? body.messages
    : []) as RequestMessage[];

  // Message Edit (ADR 0015): the client sends the AG-UI id of the user message
  // it is rewriting; the worker resolves it to a Pi session entry and rewinds
  // before prompting. Anything but a non-empty string is rejected as a bad
  // request instead of being forwarded as a silent no-op.
  const branchFromMessageId = forwardedProps.branchFromMessageId;
  if (
    branchFromMessageId !== undefined &&
    (typeof branchFromMessageId !== "string" || branchFromMessageId.length === 0)
  ) {
    return new Response(
      JSON.stringify({ error: "branchFromMessageId must be a non-empty string" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  // Structured comments travel alongside the prompt (spec D2). Validate their
  // shape and limits before any session mutation or worker call; the Worker
  // re-validates branch-dependent rules (unknown threadId, duplicates,
  // overlapping open anchors, missing response message).
  const parsedComments = parseOutgoingComments(forwardedProps.comments);
  if (!parsedComments.ok) {
    return new Response(
      JSON.stringify({ error: parsedComments.error }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }
  const comments = parsedComments.comments;

  const runId = (body.runId as string | undefined) ?? crypto.randomUUID();
  const sink = isTracingEnabled() ? new FileTraceSink({ runId }) : null;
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
      log.info("request.start", {
        threadId,
        sessionId,
        project,
        modelId,
        messageCount: messages.length,
      });

      const access = await authorizeCodingAgentSession({ userId: user.id, sessionId });
      log.info("db.lookup", {
        found: access.outcome !== "not-found",
        sessionId,
      });
      if (access.outcome !== "owner") {
        await closeSink();
        return new Response("Session not found", { status: 404 });
      }
      if (access.project !== project) {
        await closeSink();
        return new Response("Session project mismatch", { status: 400 });
      }

      const client = openWorkerClient();

      log.info("model.mapping", { from: modelId, to: piModelId });

      const initStop = log.startTimer("worker.initialize");
      const prompt = promptTextFromContent(messages[messages.length - 1]?.content);
      let workerStream: ReadableStream<Uint8Array>;
      try {
        await client.initializeSession({
          userId: user.id,
          sessionId,
          project,
          modelId: piModelId,
          _traceRunId: runId,
        });
        initStop();

        const sendStop = log.startTimer("worker.sendPrompt", {
          promptLength: prompt.length,
        });
        workerStream = await client.sendPrompt({
          sessionId,
          prompt,
          messages: stripNonTailAttachmentData(messages),
          modelId: piModelId,
          thinkingLevel,
          branchFromMessageId,
          comments,
          _traceRunId: runId,
        });
        sendStop();
      } catch (err) {
        // A rejection before the stream exists (busy Message Edit, missing Pi
        // session, blocked model) is not a run: answer with the worker's own
        // message and the matching status so the composer shows its banner.
        // Left to Next.js, the throw would become a generic 500 with none of
        // the worker's text — and no way for the hook to tell them apart.
        log.error("worker.error", { message: String(err) });
        await closeSink();
        return workerErrorResponse(err);
      }

      await touchSession({ userId: user.id, sessionId });

      // Save first user message as session label (if not already set)
      if (!access.session.label) {
        const firstUserMsg = messages.find((m) => m.role === "user");
        const finalLabel = labelFromFirstPrompt(
          promptTextFromContent(firstUserMsg?.content) ||
            comments?.[0]?.text ||
            "",
        );
        if (finalLabel) {
          await updateSessionLabel({
            userId: user.id,
            sessionId,
            label: finalLabel,
          });
          log.info("db.label_saved", { sessionId, label: finalLabel });
        }
      }

      log.info("stream.start");
      const encoder = new TextEncoder();
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const streamStop = log.startTimer("stream.duration", { sessionId });
          let relaySummary: RelaySummary | null = null;
          let closeReason = "reader_done";

          try {
            relaySummary = await relayLoggedAguiNdjsonToSse({
              workerStream,
              controller,
              encoder,
              log,
              onReader: (r) => {
                reader = r;
              },
            });
          } catch (err) {
            closeReason = "error";
            log.error("stream.error", { message: String(err) });
            const errorEvent = {
              type: EventType.RUN_ERROR,
              threadId: sessionId,
              runId,
              message: String(err),
            } as BaseEvent;
            emitAguiSseEvent(controller, encoder, errorEvent);
          } finally {
            streamStop();
            log.info("stream.summary", {
              sessionId,
              closeReason,
              relaySummary,
            });
            log.info("stream.close", { sessionId, closeReason });
            controller.close();
            await closeSink();
          }
        },
        async cancel() {
          log.info("stream.cancel", { sessionId });
          if (reader) {
            try {
              await reader.cancel();
            } catch (err) {
              log.warn("stream.reader_cancel_failed", { message: String(err) });
            }
          }
          await closeSink();
        },
      });

      req.signal.addEventListener("abort", () => {
        log.info("client.aborted");
        if (reader) {
          reader.cancel().catch((err) => {
            log.warn("stream.reader_cancel_failed", { message: String(err) });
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
