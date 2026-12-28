/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupMswServer } from "../../helpers/msw-server";

const { SubagentToolLink } = await import("@/components/code/subagent-tool-link");

interface CapturedLookup {
  pathname: string;
  toolCallId: string | null;
}

const lookups: CapturedLookup[] = [];
let failLookup = false;

setupMswServer(
  http.get("*/api/agent/code/sessions/p/subagent", ({ request }) => {
    const url = new URL(request.url);
    lookups.push({
      pathname: url.pathname,
      toolCallId: url.searchParams.get("toolCallId"),
    });
    if (failLookup) {
      return new HttpResponse("Subagent session not found for tool call", {
        status: 404,
      });
    }
    return HttpResponse.json({ subSessionId: "child-1" });
  }),
);

beforeEach(() => {
  lookups.length = 0;
  failLookup = false;
});

afterEach(cleanup);

describe("SubagentToolLink", () => {
  it("resolves the subagent session through the parent-guarded route", async () => {
    render(<SubagentToolLink project="proj" parentSessionId="p" toolCallId="tc-1" />);

    await waitFor(() => {
      const link = screen.getByRole("link", { name: /subagent session/i });
      expect(link.getAttribute("href")).toBe(
        "/agent/code/proj/p/subagent/child-1",
      );
    });
    expect(lookups).toEqual([
      { pathname: "/api/agent/code/sessions/p/subagent", toolCallId: "tc-1" },
    ]);
  });

  it("renders nothing when the lookup fails", async () => {
    failLookup = true;

    const { container } = render(
      <SubagentToolLink project="proj" parentSessionId="p" toolCallId="tc-1" />,
    );

    await waitFor(() => expect(lookups).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(container.firstChild).toBeNull();
  });
});
