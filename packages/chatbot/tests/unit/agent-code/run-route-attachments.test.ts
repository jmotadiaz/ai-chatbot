import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { rpcStream } from "coding-agent/testing";
import type { WorkerScenario } from "coding-agent/testing";

const { USER_ID } = vi.hoisted(() => ({
  USER_ID: "00000000-0000-0000-0000-00000000a11c",
}));

vi.mock("@/lib/features/auth/with-auth/handler", () => ({
  withAuth:
    <T>(handler: T) =>
    async (req: Request) =>
      (handler as never as (user: { id: string }, req: Request) => Promise<Response>)(
        { id: USER_ID },
        req,
      ),
}));

vi.mock("tracing", () => ({
  isTracingEnabled: () => false,
  acquireTraceSink: async () => null,
  releaseTraceSink: async () => {},
  retainTraceSink: () => async () => {},
  FileTraceSink: class {
    async open() {}
    async close() {}
  },
  runWithTraceContext: <T>(_ctx: unknown, fn: () => Promise<T>) => fn(),
  getTraceLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    startTimer: () => () => {},
  }),
}));

import { setupGatewayHarness } from "../../helpers/gateway-harness";
import { setupWorkerHarness } from "../../helpers/worker-harness";
import { setupTestDb } from "../../helpers/db-setup";
import { codingAgentSessions, user as userTable } from "@/lib/infrastructure/db/schema";
import { POST } from "@/app/(chat)/api/agent/code/route";
import {
  promptTextFromContent,
  stripNonTailAttachmentData,
  type RequestMessage,
} from "@/lib/features/code/run-request-messages";

/**
 * Both seams the route touches are answered in-process by their providers'
 * toolkits: the PUBLIC Model Gateway catalog through `setupGatewayHarness` and
 * the worker RPC through `setupWorkerHarness` (ADR 0016). The route and the
 * `WorkerClient` run for real; nothing listens on a port.
 */
const gateway = setupGatewayHarness();
const worker = setupWorkerHarness(gateway.server);

let scenario: WorkerScenario;
let db: Awaited<ReturnType<typeof setupTestDb>>;

async function sessionLabel(): Promise<string | null | undefined> {
  const [row] = await db
    .select()
    .from(codingAgentSessions)
    .where(eq(codingAgentSessions.sessionId, "s"));
  return row?.label;
}

function sendPromptCalls() {
  return scenario.calls.filter((call) => call.method === "sendPrompt");
}

function makeRequest(messages: RequestMessage[]) {
  return new Request("http://test/api/agent/code", {
    method: "POST",
    body: JSON.stringify({
      threadId: "t1",
      runId: "run-1",
      context: [
        { description: "project", value: "p" },
        { description: "sessionId", value: "s" },
        { description: "modelId", value: "Deepseek v4.1 Flash" },
      ],
      messages,
    }),
  });
}

beforeAll(async () => {
  db = await setupTestDb();
  await db.insert(userTable).values({ id: USER_ID, email: "run-attachments@example.com" });
});

beforeEach(async () => {
  await db.delete(codingAgentSessions);
  await gateway.use();
  // The run route authorizes through the guardian against the real store:
  // the run request below addresses session "s" of project "p".
  await db.insert(codingAgentSessions).values({
    userId: USER_ID,
    sessionId: "s",
    project: "p",
  });
  // A run with no events: this suite is about what the route forwards.
  scenario = worker.use({ responders: { sendPrompt: () => rpcStream([]) } });
});

describe("promptTextFromContent", () => {
  it("passes string content through unchanged", () => {
    expect(promptTextFromContent("hello")).toBe("hello");
  });

  it("joins the text parts of an InputContent[] array", () => {
    expect(
      promptTextFromContent([
        { type: "text", text: "look at this" },
        { type: "image", source: { type: "data", value: "x", mimeType: "image/png" } },
      ]),
    ).toBe("look at this");
  });

  it("returns an empty string for undefined content", () => {
    expect(promptTextFromContent(undefined)).toBe("");
  });
});

describe("stripNonTailAttachmentData", () => {
  it("blanks out data-source values on every message except the last", () => {
    const messages: RequestMessage[] = [
      {
        id: "u1",
        role: "user",
        content: [
          { type: "text", text: "first" },
          { type: "image", source: { type: "data", value: "old-payload", mimeType: "image/png" } },
        ],
      },
      { id: "a1", role: "assistant", content: "reply" },
      {
        id: "u2",
        role: "user",
        content: [
          { type: "text", text: "second" },
          { type: "image", source: { type: "data", value: "tail-payload", mimeType: "image/png" } },
        ],
      },
    ];

    const stripped = stripNonTailAttachmentData(messages);

    const firstImage = (stripped[0]!.content as Array<Record<string, unknown>>)[1]!
      .source as Record<string, unknown>;
    expect(firstImage.value).toBe("");
    expect(firstImage.mimeType).toBe("image/png");

    const tailImage = (stripped[2]!.content as Array<Record<string, unknown>>)[1]!
      .source as Record<string, unknown>;
    expect(tailImage.value).toBe("tail-payload");
  });

  it("leaves string-content messages and the empty-array case untouched", () => {
    expect(stripNonTailAttachmentData([])).toEqual([]);
    const messages: RequestMessage[] = [{ id: "u1", role: "user", content: "hello" }];
    expect(stripNonTailAttachmentData(messages)).toEqual(messages);
  });
});

describe("POST /api/agent/code with attachments", () => {
  it("extracts the prompt text and forwards the tail message's structured content to the worker", async () => {
    const messages: RequestMessage[] = [
      {
        id: "u1",
        role: "user",
        content: [
          { type: "text", text: "look at this" },
          {
            type: "image",
            source: { type: "data", value: "aW1hZ2U=", mimeType: "image/png" },
          },
        ],
      },
    ];

    const res = await POST(makeRequest(messages) as never);
    expect(res.status).toBe(200);
    await res.text();

    expect(sendPromptCalls()).toHaveLength(1);
    const params = sendPromptCalls()[0]!.params as {
      prompt: string;
      messages: RequestMessage[];
    };
    expect(params.prompt).toBe("look at this");
    expect(params.messages[0]!.content).toEqual(messages[0]!.content);
  });

  it("derives the session label from an attachment-first first message", async () => {
    const messages: RequestMessage[] = [
      {
        id: "u1",
        role: "user",
        content: [
          { type: "text", text: "please review this file\nsecond line" },
          { type: "document", source: { type: "data", value: "eA==", mimeType: "text/plain" } },
        ],
      },
    ];

    const res = await POST(makeRequest(messages) as never);
    await res.text();

    expect(await sessionLabel()).toBe("please review this file");
  });

  it("does not set a label when the first user message has no typed text (image-only)", async () => {
    const messages: RequestMessage[] = [
      {
        id: "u1",
        role: "user",
        content: [
          { type: "image", source: { type: "data", value: "aW1hZ2U=", mimeType: "image/png" } },
        ],
      },
    ];

    const res = await POST(makeRequest(messages) as never);
    await res.text();

    expect(await sessionLabel()).toBeNull();
  });
});
