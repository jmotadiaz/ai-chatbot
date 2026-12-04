import { FileTraceSink, isTracingEnabled } from "tracing";
import type { LogLevel } from "tracing";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

const LOG_LEVELS: ReadonlySet<string> = new Set(["debug", "info", "warn", "error"]);

/** Single path component, no separators: `FileTraceSink` derives a directory
 * name from the runId, so `.` and `/` are excluded up front. */
const SAFE_ID = /^[\w@+.-]{1,128}$/;

interface TraceBody {
  runId: string;
  sessionId?: string;
  eventName: string;
  level: LogLevel;
  payload?: unknown;
}

function validateBody(body: unknown): TraceBody | string {
  if (typeof body !== "object" || body === null) {
    return "Body must be a JSON object";
  }
  const { runId, sessionId, eventName, level, payload } = body as Record<string, unknown>;

  if (typeof runId !== "string" || !SAFE_ID.test(runId)) {
    return "runId must be a non-empty string without path separators";
  }
  if (sessionId !== undefined && (typeof sessionId !== "string" || !SAFE_ID.test(sessionId))) {
    return "sessionId must be a string without path separators";
  }
  if (typeof eventName !== "string" || eventName.length === 0 || eventName.length > 256) {
    return "eventName must be a non-empty string of at most 256 characters";
  }
  if (typeof level !== "string" || !LOG_LEVELS.has(level)) {
    return "level must be one of debug, info, warn, error";
  }
  return { runId, sessionId, eventName, level: level as LogLevel, payload };
}

/**
 * Client-side tracing (see `writeClientTrace`). Cookie-authenticated like any
 * other agent-code route: only a signed-in session may write trace lines.
 */
export const POST = withAuth(async (_user, req) => {
  if (!isTracingEnabled()) {
    return new Response(null, { status: 204 });
  }

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return Response.json({ error: "Body must be valid JSON" }, { status: 400 });
  }
  const body = validateBody(parsed);
  if (typeof body === "string") {
    return Response.json({ error: body }, { status: 400 });
  }

  const sink = new FileTraceSink({ runId: body.runId, truncate: false });
  await sink.open();

  sink.write({
    timestamp: new Date().toISOString(),
    runId: body.runId,
    layer: "client",
    sessionId: body.sessionId,
    level: body.level,
    eventName: body.eventName,
    payload: body.payload,
  });

  await sink.close();
  return new Response(null, { status: 201 });
});
