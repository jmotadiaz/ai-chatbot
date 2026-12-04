import { NextResponse } from "next/server";
import { withAuth } from "@/lib/features/auth/with-auth/handler";
import {
  getCodingAgentSessions,
  createCodingAgentSession,
} from "@/lib/features/code/actions";

// Internal, cookie-authenticated listing: the first page of the Project's
// sessions, with the same pagination contract as the Session History page.
export const GET = withAuth<{ project: string }>(async (_user, _req, ctx) => {
  const { project } = await ctx.params;
  const result = await getCodingAgentSessions({ project });
  return NextResponse.json(result);
});

export const POST = withAuth<{ project: string }>(async (_user, req, ctx) => {
  const { project } = await ctx.params;
  const { modelId } = await req.json();
  const session = await createCodingAgentSession(project, modelId);
  return NextResponse.json(session);
});
