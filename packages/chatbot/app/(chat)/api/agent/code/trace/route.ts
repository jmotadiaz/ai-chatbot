import { FileTraceSink, isTracingEnabled } from "tracing";
import type { LogLevel } from "tracing";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

const LOG_LEVELS: ReadonlySet<string> = new Set(["debug", "info", "warn", "error"]);

/** Single path component, no separators: `FileTraceSink` derives a directory
 * name from the runId, so `/` (and any other separator) is excluded, and dots
 * are too — otherwise `".."` would validate and escape the trace directory. */
const SAFE_ID = /^[\w@+-]{1,128}$/;

interface TraceBody {
  runId: string;
  sessionId?: string;
  eventName: string;
  level: LogLevel;
  payload?: unknown;
}

/** The outcome of validating the trace request body. The string is the
 * user-facing 400 message; `ok` keeps the success/error channels apart in the
 * type system instead of overloading `string` as an error marker. */
type ValidatedTraceBody = { ok: true; body: TraceBody } | { ok: false; error: string };

function validateBody(body: unknown): ValidatedTraceBody {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const { runId, sessionId, eventName, level, payload } = body as Record<string, unknown>;

  if (typeof runId !== "string" || !SAFE_ID.test(runId)) {
    return { ok: false, error: "runId must be a non-empty string without path separators or dots" };
  }
  if (sessionId !== undefined && (typeof sessionId !== "string" || !SAFE_ID.test(sessionId))) {
    return { ok: false, error: "sessionId must be a string without path separators or dots" };
  }
  if (typeof eventName !== "string" || eventName.length === 0 || eventName.length > 256) {
    return {
      ok: false,
      error: "eventName must be a non-empty string of at most 256 characters",
    };
  }
  if (typeof level !== "string" || !LOG_LEVELS.has(level)) {
    return { ok: false, error: "level must be one of debug, info, warn, error" };
  }
  return { ok: true, body: { runId, sessionId, eventName, level: level as LogLevel, payload } };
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
  const validated = validateBody(parsed);
  if (!validated.ok) {
    return Response.json({ error: validated.error }, { status: 400 });
  }
  const body = validated.body;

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
