import { config } from "config";
import { WorkerClient } from "coding-agent/client";
import { withAuth } from "@/lib/features/auth/with-auth/handler";
import { getSession } from "@/lib/features/code/session-store";

export const POST = withAuth(async (user, req) => {
  const { sessionId } = (await req.json()) as { sessionId: string };
  const dbSession = await getSession({ userId: user.id, sessionId });
  if (!dbSession) {
    return new Response("Session not found", { status: 404 });
  }
  const client = new WorkerClient(config.codingAgentWorkerUrl());
  const result = await client.cancelRun({
    sessionId,
    _traceRunId: crypto.randomUUID(),
  });
  return Response.json(result);
});
