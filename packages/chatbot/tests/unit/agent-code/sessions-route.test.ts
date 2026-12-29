import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const { USER_ID, OTHER_ID } = vi.hoisted(() => ({
  USER_ID: "00000000-0000-0000-0000-0000000005e5",
  OTHER_ID: "00000000-0000-0000-0000-0000000005e6",
}));

vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    (handler: (user: { id: string }, req: Request) => Promise<Response>) =>
    (req: Request) =>
      handler({ id: USER_ID }, req),
}));

import { setupTestDb } from "../../helpers/db-setup";
import {
  codingAgentSessions,
  user as userTable,
} from "@/lib/infrastructure/db/schema";
import { GET } from "@/app/(chat)/api/agent/code/sessions/route";
import { fetchRecentSessions } from "@/lib/features/code/session-fetchers";

const get = GET as unknown as (req: Request) => Promise<Response>;

const row = (
  sessionId: string,
  updatedAt: string,
  overrides: Partial<typeof codingAgentSessions.$inferInsert> = {},
) => ({
  sessionId,
  userId: USER_ID,
  project: "alpha",
  label: sessionId,
  updatedAt: new Date(updatedAt),
  ...overrides,
});

describe("recent sessions, from the sidebar fetcher to the store", () => {
  beforeAll(async () => {
    const db = await setupTestDb();
    await db.insert(userTable).values([
      { id: USER_ID, email: "sessions-route@example.com" },
      { id: OTHER_ID, email: "sessions-route-other@example.com" },
    ]);
    await db.insert(codingAgentSessions).values([
      row("oldest", "2026-01-01T00:00:00Z"),
      row("older", "2026-01-02T00:00:00Z"),
      row("newest", "2026-01-03T00:00:00Z"),
      row("not-mine", "2026-01-04T00:00:00Z", { userId: OTHER_ID }),
      row("other-project", "2026-01-04T00:00:00Z", { project: "beta" }),
      row("unnamed", "2026-01-04T00:00:00Z", { label: null }),
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns only the user's latest named sessions of the project, with real dates", async () => {
    vi.stubGlobal("fetch", (path: string) =>
      get(new Request(`http://test${path}`)),
    );

    const sessions = await fetchRecentSessions({ project: "alpha", limit: 2 });

    expect(sessions.map((session) => session.sessionId)).toEqual([
      "newest",
      "older",
    ]);
    expect(sessions[0].updatedAt).toEqual(new Date("2026-01-03T00:00:00Z"));
  });

  it.each(["limit=10", "project=alpha", "project=alpha&limit=5000"])(
    "rejects ?%s",
    async (query) => {
      const response = await get(
        new Request(`http://test/api/agent/code/sessions?${query}`),
      );
      expect(response.status).toBe(400);
    },
  );
});
