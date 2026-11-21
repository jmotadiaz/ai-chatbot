import { config } from "config";
import { WorkerClient } from "coding-agent/client";
import { withAuth } from "@/lib/features/auth/with-auth/handler";
import { getSession } from "@/lib/features/code/session-store";

function getSessionIdFromUrl(url: URL): string {
  const parts = url.pathname.split("/");
  // /api/agent/code/sessions/[sessionId]/status
  return decodeURIComponent(parts[parts.length - 2] ?? "");
}

export const GET = withAuth(async (user, req) => {
  const sessionId = getSessionIdFromUrl(new URL(req.url));
  const dbSession = await getSession({ userId: user.id, sessionId });
  if (!dbSession) {
    return Response.json({ running: false }, { status: 404 });
  }
  const client = new WorkerClient(config.codingAgentWorkerUrl());
  const result = await client.getSessionStatus({ sessionId });
  return Response.json(result);
});
