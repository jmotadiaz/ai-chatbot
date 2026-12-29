import { NextResponse } from "next/server";
import { config } from "config";
import { withAuth } from "@/lib/features/auth/with-auth/handler";
import { listSessions } from "@/lib/features/code/session-store";
import type { CodingAgentSessionListing } from "@/lib/features/code/types";

const MAX_LIMIT = 50;

/** The user's most recent named sessions of one project, for the sidebar. */
export const GET = withAuth(async (user, req) => {
  if (!config.codingAgentEnabled()) {
    return new Response("Not found", { status: 404 });
  }

  const params = new URL(req.url).searchParams;
  const project = params.get("project");
  const limit = Number(params.get("limit"));
  if (!project || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return new Response("Bad request", { status: 400 });
  }

  const { sessions } = await listSessions({ userId: user.id, project, limit });
  return NextResponse.json(
    sessions.map(
      ({ id, sessionId, label, updatedAt }): CodingAgentSessionListing => ({
        id,
        sessionId,
        label,
        updatedAt,
      }),
    ),
  );
});
