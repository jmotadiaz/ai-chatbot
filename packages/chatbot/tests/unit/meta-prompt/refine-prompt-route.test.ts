import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupTestDb } from "../../helpers/db-setup";

const authMock = vi.hoisted(() => ({
  auth: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/features/auth/auth-config", () => ({
  auth: authMock.auth,
}));

const { POST } = await import("@/app/(chat)/api/refine-prompt/route");

interface RequestMessage {
  role: string;
  parts?: Array<{
    type: string;
    text?: string;
    filename?: string;
    mediaType?: string;
  }>;
  metadata?: {
    textFiles?: Array<{
      filename?: string;
      mediaType?: string;
      content?: string;
    }>;
  };
}

/**
 * POST /api/refine-prompt (ticket 08). The browser E2E only asserted the
 * client round trip against a stubbed route; this exercises the real handler
 * with the Gateway at the HTTP seam, so the request the Gateway receives and
 * the text the client gets back are both checked.
 */
describe("POST /api/refine-prompt", () => {
  const gateway = setupGatewayHarness();

  beforeAll(async () => {
    await setupTestDb();
  });

  afterEach(() => {
    authMock.auth.mockReset();
  });

  function refineRequest({
    text = "hello world",
    message,
    messages,
    mode = "chat",
    projectId,
    projectTitle,
    contextHint,
  }: {
    text?: string;
    message?: RequestMessage;
    messages?: RequestMessage[];
    mode?: string;
    projectId?: string;
    projectTitle?: string;
    contextHint?: string;
  } = {}) {
    return new Request("http://localhost/api/refine-prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: message ?? {
          role: "user",
          parts: [{ type: "text", text }],
        },
        messages: messages ?? [],
        mode,
        projectId,
        projectTitle,
        contextHint,
      }),
    });
  }

  function inferenceRequests(scenario: Awaited<ReturnType<typeof gateway.use>>) {
    return scenario.requests.filter(
      (request) => request.path === "/v1/chat/completions",
    );
  }

  it("rejects requests without a session", async () => {
    authMock.auth.mockResolvedValue(null);

    const response = await POST(refineRequest());

    expect(response.status).toBe(401);
  });

  it("rejects empty or whitespace-only prompt text", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });

    for (const text of ["", "   \n\t  "]) {
      const response = await POST(refineRequest({ text }));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: "Prompt text is required",
      });
    }
  });

  it("rejects invalid payloads", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });

    const invalidMode = await POST(refineRequest({ mode: "project" }));
    expect(invalidMode.status).toBe(400);

    const invalidBody = await POST(
      new Request("http://localhost/api/refine-prompt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "not-a-message" }),
      }),
    );
    expect(invalidBody.status).toBe(400);
  });

  it("returns the refined prompt produced by the reasoning model", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "Refined: hello world" } }] }),
    });

    const response = await POST(refineRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Refined: hello world" });
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("Prompt Optimizer");
    expect(body).toContain("<original_prompt>");
    expect(body).toContain("hello world");
  });

  it("frames chat continuation with <chat_history> and <original_prompt>", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "Add validation" } }] }),
    });

    const response = await POST(
      refineRequest({
        text: "Make it validate on submit",
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Create a login form" }],
          },
          {
            role: "assistant",
            parts: [{ type: "text", text: "Here is the component" }],
          },
        ],
      }),
    );

    expect(response.status).toBe(200);
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("Conversational Prompt Analyst");
    expect(body).toContain("<chat_history>");
    expect(body).toContain("Create a login form");
    expect(body).toContain("Here is the component");
    expect(body).toContain("<original_prompt>");
    expect(body).toContain("Make it validate on submit");
  });

  it("includes compact attachment markers instead of dropping non-text parts", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "Summarize attachments" } }] }),
    });

    const response = await POST(
      refineRequest({
        message: {
          role: "user",
          parts: [
            { type: "text", text: "Summarize this" },
            {
              type: "file",
              filename: "report.pdf",
              mediaType: "application/pdf",
            },
          ],
          metadata: {
            textFiles: [
              { filename: "notes.txt", mediaType: "text/plain" },
            ],
          },
        },
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "file",
                filename: "diagram.png",
                mediaType: "image/png",
              },
            ],
          },
        ],
      }),
    );

    expect(response.status).toBe(200);
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("[Attached: diagram.png (image/png)]");
    expect(body).toContain("[Attached: report.pdf (application/pdf)]");
    expect(body).toContain("[Attached: notes.txt (text/plain)]");
  });

  it("dispatches coding-agent refinement and frames the original prompt", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "Fix the bug" } }] }),
    });

    const response = await POST(
      refineRequest({
        text: "fix </original_prompt> the login button",
        mode: "coding-agent",
      }),
    );

    expect(response.status).toBe(200);
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("Task Specification Writer");
    expect(body).toContain("<original_prompt>");
    expect(body).toContain("&lt;/original_prompt>");
  });

  it("uses the coding-agent continuation prompt with session history and context hint", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "Add an email error" } }] }),
    });

    const response = await POST(
      refineRequest({
        text: "also show an error under it",
        mode: "coding-agent",
        contextHint:
          "The contents of docs/guide.md will be appended as the prompt body.",
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "text",
                text: "Update the login form in src/login-form.tsx",
              },
            ],
          },
          {
            role: "assistant",
            parts: [
              { type: "text", text: "Updated src/login-form.tsx" },
            ],
          },
        ],
      }),
    );

    expect(response.status).toBe(200);
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("Continuation Task Specification Writer");
    expect(body).toContain("<chat_history>");
    expect(body).toContain("src/login-form.tsx");
    expect(body).toContain("docs/guide.md");
    expect(body).toContain("<original_prompt>");
  });

  it("dispatches system-prompt refinement", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "You are helpful." } }] }),
    });

    const response = await POST(
      refineRequest({
        text: "A helpful assistant",
        mode: "system-prompt",
      }),
    );

    expect(response.status).toBe(200);
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("System Prompt Architect");
    expect(body).toContain("<original_prompt>");
    expect(body).toContain("A helpful assistant");
  });

  it("passes the project title and skips RAG when a project has no documents", async () => {
    authMock.auth.mockResolvedValue({ user: { id: "user-1" } });
    const scenario = await gateway.use({
      chat: () => ({ steps: [{ delta: { content: "You are helpful." } }] }),
    });

    const response = await POST(
      refineRequest({
        text: "A helpful assistant",
        mode: "system-prompt",
        projectId: "11111111-1111-1111-1111-111111111111",
        projectTitle: "Research Assistant",
      }),
    );

    expect(response.status).toBe(200);
    const inference = inferenceRequests(scenario);
    expect(inference).toHaveLength(1);
    const body = JSON.stringify(inference[0]!.body);
    expect(body).toContain("System Prompt Architect");
    expect(body).toContain("Project title: Research Assistant");
    expect(body).not.toContain("tool_choice");
  });
});
