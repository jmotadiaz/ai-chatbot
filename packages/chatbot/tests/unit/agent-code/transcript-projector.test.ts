import { describe, it, expect, vi } from "vitest";
import type { Message, ToolCall } from "@ag-ui/client";
import type { CommentThread, CommentThreadMessage } from "coding-agent/protocol";
import {
  projectTranscript,
  selectAbandonedBranch,
  type ProjectTranscriptArgs,
} from "@/lib/features/code/transcript-projector";
import { findOrphanedResponseComment } from "@/lib/features/code/response-comments";
import type { ResponsePendingComment } from "@/lib/features/code/pending-comments/types";

function userMsg(id: string, content = "hi"): Message {
  return { id, role: "user", content } as Message;
}
function reasoningMsg(id: string, content = "let me think"): Message {
  return { id, role: "reasoning", content } as Message;
}
function assistantMsg(
  id: string,
  content = "",
  toolCalls: ToolCall[] = [],
): Message {
  return { id, role: "assistant", content, toolCalls } as Message;
}
function toolMsg(id: string, toolCallId: string, content: string): Message {
  return { id, role: "tool", toolCallId, content } as Message;
}
function bashCall(id: string, cmd: string): ToolCall {
  return {
    id,
    type: "function",
    function: { name: "bash", arguments: JSON.stringify({ command: cmd }) },
  } as ToolCall;
}
function readCall(
  id: string,
  path: string,
  offset?: number,
  limit?: number,
): ToolCall {
  return {
    id,
    type: "function",
    function: {
      name: "read",
      arguments: JSON.stringify({ path, offset, limit }),
    },
  } as ToolCall;
}

function project(
  messages: readonly Message[],
  overrides: Partial<ProjectTranscriptArgs> = {},
) {
  return projectTranscript({
    messages,
    isRunning: false,
    ...overrides,
  });
}

function onlyCycle(projection: ReturnType<typeof project>) {
  const cycle = projection.blocks.find((block) => block.kind === "cycle");
  if (cycle?.kind !== "cycle") throw new Error("expected cycle block");
  return cycle;
}

describe("projectTranscript pairing", () => {
  it("returns no blocks for empty input", () => {
    const projection = project([]);
    expect(projection.blocks).toEqual([]);
    expect(projection.turnFilesByBlockId.size).toBe(0);
  });

  it("emits user and response blocks in order and omits empty assistants", () => {
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1", "answer"),
      assistantMsg("a2"),
    ]);
    expect(
      projection.blocks.map((block) =>
        block.kind === "cycle" ? "cycle" : block.message.id,
      ),
    ).toEqual(["u1", "a1"]);
  });

  it("pairs a tool result with its toolCallId into the matching group", () => {
    const projection = project([
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
      toolMsg("r1", "t1", "file.txt\n"),
    ]);
    const cycle = onlyCycle(projection);
    const step = cycle.cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.id).toBe("t1");
    expect(step.group.name).toBe("bash");
    expect(step.group.summary).toBe("ls");
    expect(step.group.result).toBe("file.txt\n");
    expect(step.group.status).toBe("ok");
    // No toolTimings were provided, so finishedAt must stay undefined rather
    // than being fabricated with Date.now().
    expect(step.group.finishedAt).toBeUndefined();
  });

  it("marks status error when toolErrors contains the toolCallId", () => {
    const projection = project(
      [
        assistantMsg("a1", "", [bashCall("t1", "false")]),
        toolMsg("r1", "t1", "exit 1"),
      ],
      { toolErrors: new Map([["t1", true]]) },
    );
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.status).toBe("error");
  });

  it("drops orphan tool messages silently without console noise", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const projection = project([
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
      toolMsg("r1", "orphan", "x"),
    ]);
    const cycle = onlyCycle(projection);
    expect(cycle.cycle.steps).toHaveLength(1);
    const step = cycle.cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.result).toBeUndefined();
    expect(debug).not.toHaveBeenCalled();
    debug.mockRestore();
  });

  it("preserves toolGroups order from the assistant message", () => {
    const projection = project([
      assistantMsg("a1", "", [
        bashCall("t1", "ls"),
        bashCall("t2", "pwd"),
      ]),
      toolMsg("r2", "t2", "/home"),
      toolMsg("r1", "t1", "a.txt\n"),
    ]);
    const steps = onlyCycle(projection).cycle.steps;
    const ids = steps.map((step) => (step.kind === "tool" ? step.group.id : ""));
    expect(ids).toEqual(["t1", "t2"]);
  });

  it("flushes a trailing assistant tool call as a cycle", () => {
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
    ]);
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "cycle",
    ]);
  });

  it("folds reasoning messages without touching tool groups", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("r0", "thinking..."),
      assistantMsg("a1", "done"),
    ]);
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "cycle",
      "response",
    ]);
    const cycle = onlyCycle(projection);
    expect(cycle.cycle.steps.map((step) => step.kind)).toEqual(["reasoning"]);
  });

  it("pairs tool results by id even when reasoning appears between the assistant and result", () => {
    const projection = project([
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
      reasoningMsg("r0", "thinking..."),
      toolMsg("r1", "t1", "file.txt\n"),
    ]);
    const cycle = onlyCycle(projection);
    expect(cycle.cycle.steps.map((step) => step.kind)).toEqual([
      "tool",
      "reasoning",
    ]);
    const tool = cycle.cycle.steps[0];
    if (tool?.kind !== "tool") throw new Error("expected tool step");
    expect(tool.group.result).toBe("file.txt\n");
    expect(tool.group.status).toBe("ok");
  });

  it("marks a tool as finished when STEP timing finished even if the result is not adjacent yet", () => {
    const projection = project(
      [assistantMsg("a1", "", [bashCall("t1", "ls")])],
      {
        toolTimings: new Map([["t1", { startedAt: 100, finishedAt: 200 }]]),
      },
    );
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group).toEqual(
      expect.objectContaining({
        status: "ok",
        startedAt: 100,
        finishedAt: 200,
      }),
    );
  });

  it("marks every historical tool group ok/error when loaded with no timings", () => {
    const projection = project(
      [
        assistantMsg("a1", "", [
          bashCall("t1", "ls"),
          bashCall("t2", "false"),
        ]),
        toolMsg("r1", "t1", "file.txt\n"),
        toolMsg("r2", "t2", "exit 1"),
      ],
      { toolErrors: new Map([["t2", true]]) },
    );
    const steps = onlyCycle(projection).cycle.steps;
    const groups = steps.map((step) =>
      step.kind === "tool" ? step.group : null,
    );
    expect(groups[0]).toEqual(
      expect.objectContaining({
        status: "ok",
        startedAt: undefined,
        finishedAt: undefined,
      }),
    );
    expect(groups[1]).toEqual(
      expect.objectContaining({
        status: "error",
        startedAt: undefined,
        finishedAt: undefined,
      }),
    );
  });

  it("leaves a genuinely in-flight tool call as running", () => {
    const projection = project([
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
    ]);
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.status).toBe("running");
  });

  it("is memo-stable: identical inputs produce field-equal groups across two calls", () => {
    const messages = [
      userMsg("u1"),
      assistantMsg("a1", "", [bashCall("t1", "ls"), bashCall("t2", "pwd")]),
      toolMsg("r1", "t1", "file.txt\n"),
      toolMsg("r2", "t2", "/home"),
    ];
    const first = onlyCycle(project(messages)).cycle.steps;
    const second = onlyCycle(project(messages)).cycle.steps;

    expect(first).toHaveLength(second.length);
    first.forEach((step, index) => {
      if (step.kind !== "tool") throw new Error("expected tool step");
      const other = second[index];
      if (other?.kind !== "tool") throw new Error("expected tool step");
      expect(step.group.id).toBe(other.group.id);
      expect(step.group.name).toBe(other.group.name);
      expect(step.group.status).toBe(other.group.status);
      expect(step.group.result).toBe(other.group.result);
      expect(step.group.startedAt).toBe(other.group.startedAt);
      expect(step.group.finishedAt).toBe(other.group.finishedAt);
      expect(step.group.summary).toBe(other.group.summary);
      expect(step.group.summaryTitle).toBe(other.group.summaryTitle);
      expect(step.group.args).toBe(other.group.args);
    });
  });

  it("relativizes tool paths against project option and sets summaryTitle", () => {
    const rawPath =
      "/home/user/ai-chatbot/packages/chatbot/components/code/tool-call-group.tsx";
    const projection = project(
      [assistantMsg("a1", "", [readCall("t1", rawPath, 35, 60)])],
      { project: "ai-chatbot" },
    );
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.summary).toBe("chatbot/…/code/tool-call-group.tsx:35–95");
    expect(step.group.summaryTitle).toBe(`${rawPath}:35–95`);
  });

  it("extracts summary from streaming unparsed JSON arguments", () => {
    const streamingToolCall = {
      id: "t1",
      type: "function",
      function: {
        name: "bash",
        arguments: '{"command":"pnpm build:verify',
      },
    } as ToolCall;
    const projection = project([
      assistantMsg("a1", "", [streamingToolCall]),
    ]);
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.summary).toBe("pnpm build:verify");
  });

  it("recomputes summary and updates summaryTitle when the tool result arrives", () => {
    const t1 = readCall(
      "t1",
      "packages/chatbot/components/code/tool-call-group.tsx",
    );
    const projection = project(
      [
        assistantMsg("a1", "", [t1]),
        toolMsg("r1", "t1", "export function ToolCallGroup() {}"),
      ],
      { project: "ai-chatbot" },
    );
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.status).toBe("ok");
    expect(step.group.summary).toBe("chatbot/…/code/tool-call-group.tsx");
    expect(step.group.summaryTitle).toBe(
      "packages/chatbot/components/code/tool-call-group.tsx",
    );
  });
});

describe("projectTranscript ReAct cycles", () => {
  it("folds reasoning into the cycle that precedes the response", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("a1"),
      assistantMsg("a1", "done"),
    ]);
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "cycle",
      "response",
    ]);
  });

  it("keeps tool calls without text inside a cycle", () => {
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
    ]);
    const cycle = onlyCycle(projection);
    expect(cycle.cycle.steps.map((step) => step.kind)).toEqual(["tool"]);
    expect(cycle.cycle.originMessageId).toBe("a1");
  });

  it("splits one assistant Message at its text: tools emitted with the text open the next cycle", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("a1"),
      assistantMsg("a1", "Checking the tests first.", [
        bashCall("t1", "pnpm test"),
      ]),
    ]);
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "cycle",
      "response",
      "cycle",
    ]);
    const cycles = projection.blocks.filter((block) => block.kind === "cycle");
    expect(cycles).toHaveLength(2);
    expect(cycles[0]!.kind === "cycle" && cycles[0]!.cycle.steps.map((s) => s.kind)).toEqual([
      "reasoning",
    ]);
    expect(cycles[1]!.kind === "cycle" && cycles[1]!.cycle.steps.map((s) => s.kind)).toEqual([
      "tool",
    ]);
    expect(cycles[0]!.id).not.toBe(cycles[1]!.id);
  });

  it("opens a new cycle after a response when the agent keeps working", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("a1"),
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
      assistantMsg("a2", "I found the file."),
      reasoningMsg("a3"),
      assistantMsg("a3", "", [bashCall("t2", "cat x")]),
      assistantMsg("a4", "All done."),
    ]);
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "cycle",
      "response",
      "cycle",
      "response",
    ]);
  });

  it("drops empty reasoning messages instead of opening a cycle for them", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("a1", "   "),
      assistantMsg("a1", "ok"),
    ]);
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "response",
    ]);
  });

  it("anchors the cycle to the last assistant Message that contributed steps", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("a1"),
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
      assistantMsg("a2", "", [bashCall("t2", "cat")]),
    ]);
    const cycle = onlyCycle(projection);
    expect(cycle.cycle.originMessageId).toBe("a2");
    expect(cycle.cycle.id).toBe("cycle:r:a1");
  });

  it("normalizes reasoning-only assistant originMessageId by stripping the -reason suffix", () => {
    // Reloaded transcript: reasoning `${assistantId}-reason` + empty assistant `${assistantId}`.
    const reloaded = project([
      userMsg("u1"),
      reasoningMsg("pk-a1-reason", "thinking through the edit"),
      assistantMsg("pk-a1", ""),
    ]);
    expect(reloaded.blocks.map((block) => block.kind)).toEqual([
      "user",
      "cycle",
    ]);
    const reloadedCycle = onlyCycle(reloaded);
    expect(reloadedCycle.cycle.originMessageId).toBe("pk-a1");
    expect(reloadedCycle.cycle.id).toBe("cycle:r:pk-a1-reason");

    // Live stream: only the reasoning message exists so far.
    const live = project([
      userMsg("u1"),
      reasoningMsg("pk-a2-reason", "thinking only"),
    ]);
    const liveCycle = onlyCycle(live);
    expect(liveCycle.cycle.originMessageId).toBe("pk-a2");
  });

  it("is stable across rebuilds of the same messages", () => {
    const messages = [
      userMsg("u1"),
      reasoningMsg("a1"),
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
    ];
    const first = project(messages);
    const second = project(messages);
    expect(second.blocks.map((block) => block.id)).toEqual(
      first.blocks.map((block) => block.id),
    );
  });
});

describe("projectTranscript response comment targets", () => {
  it("enables only the last non-empty assistant message of each completed turn", () => {
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1-intermediate", "answer"),
      reasoningMsg("r1"),
      assistantMsg("a1-final", "answer"),
      userMsg("u2"),
      assistantMsg("a2-final", "answer"),
    ]);
    const targets = projection.blocks.flatMap((block) =>
      block.kind === "response" && block.commentTarget
        ? [[block.message.id, block.commentTarget.turnNumber]]
        : [],
    );
    expect(targets).toEqual([
      ["a1-final", 1],
      ["a2-final", 2],
    ]);
  });

  it("does not enable the active turn but keeps previous turns available", () => {
    const projection = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "answer"),
        userMsg("u2"),
        assistantMsg("a2", "answer"),
      ],
      { isRunning: true },
    );
    const targets = projection.blocks.flatMap((block) =>
      block.kind === "response" && block.commentTarget
        ? [[block.message.id, block.commentTarget.turnNumber]]
        : [],
    );
    expect(targets).toEqual([["a1", 1]]);
  });

  it("ignores empty assistant messages when choosing the final response", () => {
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1", "answer"),
      assistantMsg("a1-tools", ""),
    ]);
    const targeted = projection.blocks.flatMap((block) =>
      block.kind === "response" && block.commentTarget
        ? [block.message.id]
        : [],
    );
    expect(targeted).toEqual(["a1"]);
  });

  it("emits no commentTarget when response comments are disabled", () => {
    const projection = project(
      [userMsg("u1"), assistantMsg("a1", "answer")],
      { enableResponseComments: false },
    );
    expect(
      projection.blocks.every(
        (block) => block.kind !== "response" || block.commentTarget === undefined,
      ),
    ).toBe(true);
  });
});

describe("projectTranscript turnFilesByBlockId", () => {
  it("anchors changed files to the response block carrying the assistant id", () => {
    const files = [{ path: "src/a.ts", status: "modified" as const }];
    const projection = project(
      [userMsg("u1"), assistantMsg("a1", "answer")],
      { turnFiles: new Map([["a1", files]]) },
    );
    const response = projection.blocks.find(
      (block) => block.kind === "response",
    );
    if (!response) throw new Error("expected response block");
    expect(projection.turnFilesByBlockId.get(response.id)).toEqual(files);
  });

  it("hosts the card on the last block carrying the assistant id", () => {
    const files = [{ path: "src/a.ts", status: "modified" as const }];
    const projection = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "checking", [bashCall("t1", "ls")]),
      ],
      { turnFiles: new Map([["a1", files]]) },
    );
    expect(projection.blocks.map((block) => block.kind)).toEqual([
      "user",
      "response",
      "cycle",
    ]);
    const response = projection.blocks[1]!;
    const cycle = projection.blocks[2]!;
    expect(projection.turnFilesByBlockId.get(response.id)).toBeUndefined();
    expect(projection.turnFilesByBlockId.get(cycle.id)).toEqual(files);
  });

  it("anchors thinking-only assistant files through the reasoning suffix", () => {
    const files = [{ path: "src/thought-only.ts", status: "modified" as const }];
    const projection = project(
      [
        userMsg("pk-u1", "think"),
        reasoningMsg("pk-a1-reason", "only thinking"),
        assistantMsg("pk-a1", ""),
      ],
      { turnFiles: new Map([["pk-a1", files]]) },
    );
    const cycle = onlyCycle(projection);
    expect(projection.turnFilesByBlockId.get(cycle.id)).toEqual(files);
  });

  it("ignores entries whose message id is not in the transcript", () => {
    const projection = project(
      [userMsg("u1")],
      {
        turnFiles: new Map([
          ["missing", [{ path: "src/a.ts", status: "modified" as const }]],
        ]),
      },
    );
    expect(projection.turnFilesByBlockId.size).toBe(0);
  });
});

describe("findOrphanedResponseComment", () => {
  const orphan: ResponsePendingComment = {
    id: "c1",
    kind: "response",
    messageId: "missing",
    turnNumber: 2,
    startLine: 3,
    endLine: 4,
    lineText: "old response",
    text: "revise this",
    createdAt: 1,
  };

  it("returns a response comment whose message no longer renders as a response", () => {
    const projection = project([userMsg("u1"), assistantMsg("a1", "answer")]);
    expect(findOrphanedResponseComment(projection, [orphan])).toBe(orphan);
    expect(
      findOrphanedResponseComment(projection, [
        { ...orphan, messageId: "a1" },
      ]),
    ).toBeUndefined();
  });

  it("treats an assistant message without a response block as unavailable", () => {
    const projection = project([userMsg("u1"), assistantMsg("a1", "")]);
    expect(
      findOrphanedResponseComment(projection, [
        { ...orphan, messageId: "a1" },
      ]),
    ).toBeDefined();
  });
});

function replyCall(id: string, threadId: string, text: string): ToolCall {
  return {
    id,
    type: "function",
    function: {
      name: "reply_to_comment",
      arguments: JSON.stringify({ threadId, text }),
    },
  } as ToolCall;
}

function threadMessage(
  overrides: Partial<CommentThreadMessage> = {},
): CommentThreadMessage {
  return {
    id: "m1",
    author: "user",
    text: "why?",
    userMessageId: "u1",
    timestamp: 1,
    ...overrides,
  };
}

function commentThread(overrides: Partial<CommentThread> = {}): CommentThread {
  return {
    id: "t1",
    anchor: {
      kind: "file",
      path: "packages/chatbot/components/code/tool-call-detail.tsx",
      startLine: 87,
      endLine: 87,
      excerpt: "const x = 1;",
    },
    resolved: false,
    messages: [threadMessage()],
    ...overrides,
  };
}

describe("projectTranscript comment threads (live replies)", () => {
  it("projects a successful reply_to_comment call into the matching thread", () => {
    const thread = commentThread();
    const projection = project(
      [
        userMsg("u1", "/comment"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Use the store.")]),
        toolMsg("r1", "tc1", "Reply recorded for comment thread t1 (tool-call-detail.tsx:87)."),
      ],
      {
        commentThreads: [thread],
        activeTurnThreadIds: ["t1"],
        isRunning: true,
      },
    );

    expect(projection.commentThreads).toHaveLength(1);
    expect(projection.commentThreads[0]?.messages.map((m) => m.id)).toEqual([
      "m1",
      "reply-tc1",
    ]);
    expect(projection.commentThreads[0]?.messages[1]).toEqual({
      id: "reply-tc1",
      author: "agent",
      text: "Use the store.",
      userMessageId: "u1",
      timestamp: 0,
    });
    expect(projection.commentThreadStatus(thread)).toBe("answered");
  });

  it("discards calls still running, calls without a result and errored calls", () => {
    const thread = commentThread();
    const running = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Pending")]),
      ],
      { commentThreads: [thread], isRunning: true },
    );
    expect(running.commentThreads[0]?.messages).toHaveLength(1);

    const rejected = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Rejected")]),
        toolMsg("r1", "tc1", "Comment thread not part of the active turn."),
      ],
      {
        commentThreads: [thread],
        toolErrors: new Map([["tc1", true]]),
        isRunning: true,
      },
    );
    expect(rejected.commentThreads[0]?.messages).toHaveLength(1);
    const step = onlyCycle(rejected).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.status).toBe("error");
  });

  it("inherits userMessageId from the thread's last user message despite mid-turn Steering", () => {
    const thread = commentThread();
    const projection = project(
      [
        userMsg("u1", "/comment"),
        userMsg("u-steer", "steer mid-turn"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Answer")]),
        toolMsg("r1", "tc1", "Reply recorded"),
      ],
      { commentThreads: [thread], isRunning: true },
    );

    expect(projection.commentThreads[0]?.messages[1]?.userMessageId).toBe(
      "u1",
    );
  });

  it("dedupes live replies against persisted agent messages by id or text", () => {
    const persistedByText = commentThread({
      messages: [
        threadMessage(),
        threadMessage({
          id: "persisted-1",
          author: "agent",
          text: "Use the store.",
          timestamp: 2,
        }),
      ],
    });
    const live = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Use the store.")]),
        toolMsg("r1", "tc1", "Reply recorded"),
      ],
      { commentThreads: [persistedByText], isRunning: true },
    );
    expect(live.commentThreads[0]?.messages).toHaveLength(2);
    expect(live.commentThreads[0]).toBe(persistedByText);

    const persistedById = commentThread({
      messages: [
        threadMessage(),
        threadMessage({
          id: "reply-tc1",
          author: "agent",
          text: "Different text",
          timestamp: 2,
        }),
      ],
    });
    const liveById = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Use the store.")]),
        toolMsg("r1", "tc1", "Reply recorded"),
      ],
      { commentThreads: [persistedById], isRunning: true },
    );
    expect(liveById.commentThreads[0]?.messages).toHaveLength(2);
  });

  it("derives D1 statuses without false replying on old no-reply threads", () => {
    const oldThread = commentThread({
      id: "t-old",
      messages: [threadMessage({ userMessageId: "u-old" })],
    });
    const activeThread = commentThread({
      id: "t-active",
      messages: [threadMessage({ userMessageId: "u-active" })]
    });
    const projection = project([userMsg("u-active")], {
      commentThreads: [oldThread, activeThread],
      activeTurnThreadIds: ["t-active"],
      isRunning: true,
    });
    expect(projection.commentThreadStatus(oldThread)).toBe("no_reply");
    expect(projection.commentThreadStatus(activeThread)).toBe("replying");

    const resolved = project([], {
      commentThreads: [
        commentThread({ id: "t-resolved", resolved: true }),
      ],
      activeTurnThreadIds: ["t-resolved"],
      isRunning: true,
    });
    expect(resolved.commentThreadStatus(resolved.commentThreads[0]!)).toBe(
      "resolved",
    );

    // An older agent reply must not hide that the latest user message is
    // still unanswered in the active Turn.
    const repliedEarlier = commentThread({
      id: "t-active",
      messages: [
        threadMessage({ id: "mu0", author: "user", userMessageId: "u0" }),
        threadMessage({
          id: "ma0",
          author: "agent",
          text: "old answer",
          userMessageId: "u0",
          timestamp: 2,
        }),
        threadMessage({ id: "mu1", author: "user", userMessageId: "u1", timestamp: 3 }),
      ],
    });
    const stillReplying = project([], {
      commentThreads: [repliedEarlier],
      activeTurnThreadIds: ["t-active"],
      isRunning: true,
    });
    expect(
      stillReplying.commentThreadStatus(stillReplying.commentThreads[0]!),
    ).toBe("replying");

    const stopped = project([], {
      commentThreads: [activeThread],
      activeTurnThreadIds: ["t-active"],
      isRunning: false,
    });
    expect(stopped.commentThreadStatus(stopped.commentThreads[0]!)).toBe(
      "no_reply",
    );

    const answered = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "", [replyCall("tc1", "t-active", "Done")]),
        toolMsg("r1", "tc1", "Reply recorded"),
      ],
      {
        commentThreads: [activeThread],
        activeTurnThreadIds: ["t-active"],
        isRunning: true,
      },
    );
    expect(answered.commentThreadStatus(answered.commentThreads[0]!)).toBe(
      "answered",
    );
  });

  it("groups cards per user message with the exchange of that Turn only", () => {
    const first = commentThread({
      id: "t1",
      messages: [
        threadMessage({ id: "m1", userMessageId: "u1", text: "first" }),
        threadMessage({
          id: "m2",
          author: "agent",
          text: "first reply",
          userMessageId: "u1",
          timestamp: 2,
        }),
        threadMessage({
          id: "m3",
          author: "user",
          userMessageId: "u2",
          text: "follow-up",
          timestamp: 3,
        }),
        threadMessage({
          id: "m4",
          author: "agent",
          text: "second reply",
          userMessageId: "u2",
          timestamp: 4,
        }),
      ],
    });
    const second = commentThread({
      id: "t2",
      messages: [threadMessage({ id: "n1", userMessageId: "u1", text: "other" })],
    });
    const projection = project([], { commentThreads: [first, second] });

    const u1Cards = projection.commentCardsByUserMessageId.get("u1") ?? [];
    expect(u1Cards.map((card) => card.thread.id)).toEqual(["t1", "t2"]);
    expect(u1Cards[0]?.userMessageId).toBe("u1");
    expect(u1Cards[0]?.exchange.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(u1Cards[1]?.exchange.map((m) => m.id)).toEqual(["n1"]);

    const u2Cards = projection.commentCardsByUserMessageId.get("u2") ?? [];
    expect(u2Cards.map((card) => card.thread.id)).toEqual(["t1"]);
    expect(u2Cards[0]?.exchange.map((m) => m.id)).toEqual(["m3", "m4"]);
  });

  it("summarizes reply_to_comment as Reply with file and response anchor labels", () => {
    const fileThread = commentThread();
    const fileProjection = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "", [replyCall("tc1", "t1", "Use the store.")]),
        toolMsg("r1", "tc1", "Reply recorded"),
      ],
      { commentThreads: [fileThread], isRunning: true },
    );
    const fileStep = onlyCycle(fileProjection).cycle.steps[0];
    if (fileStep?.kind !== "tool") throw new Error("expected tool step");
    expect(fileStep.group.summary).toBe(
      "Reply · tool-call-detail.tsx:87",
    );

    const responseThread = commentThread({
      id: "t2",
      anchor: {
        kind: "response",
        messageId: "a1",
        startLine: 7,
        endLine: 7,
        excerpt: "answer",
      },
      messages: [threadMessage({ id: "m1", userMessageId: "u2" })],
    });
    const responseProjection = project(
      [
        userMsg("u1"),
        assistantMsg("a1", "answer"),
        userMsg("u2"),
        assistantMsg("a2", "", [replyCall("tc2", "t2", "Clarified")]),
        toolMsg("r2", "tc2", "Reply recorded"),
      ],
      { commentThreads: [responseThread], isRunning: true },
    );
    const responseSteps = responseProjection.blocks.filter(
      (block) => block.kind === "cycle",
    );
    const lastStep = responseSteps[responseSteps.length - 1];
    if (lastStep?.kind !== "cycle") throw new Error("expected cycle");
    const toolStep = lastStep.cycle.steps[0];
    if (toolStep?.kind !== "tool") throw new Error("expected tool step");
    expect(toolStep.group.summary).toBe("Reply · Response 1 · L7");
  });
});

describe("projectTranscript multi-turn live replies and rejected calls", () => {
  it("never re-projects an earlier Turn's reply into a newer Turn and keeps Replying… / No reply accurate", () => {
    const multiTurnThread = commentThread({
      id: "t1",
      messages: [
        threadMessage({ id: "m1", text: "first question", userMessageId: "u1" }),
        threadMessage({
          id: "m2",
          author: "agent",
          text: "Resp 1",
          userMessageId: "u1",
          timestamp: 2,
        }),
        threadMessage({
          id: "m3",
          text: "second question",
          userMessageId: "u2",
          timestamp: 3,
        }),
      ],
    });
    const messages = [
      userMsg("u1", "/comment"),
      assistantMsg("a1", "", [replyCall("tc1", "t1", "Resp 1")]),
      toolMsg("r1", "tc1", "Reply recorded"),
      userMsg("u2", "/comment"),
      assistantMsg("a2", "", []),
    ];
    const turn2 = project(messages, {
      commentThreads: [multiTurnThread],
      activeTurnThreadIds: ["t1"],
      commentTurnUserMessageIdByThreadId: { t1: "u2" },
      isRunning: true,
    });

    // The Turn-1 reply keeps its original u1 association; no duplicate appears
    // in the Turn-2 exchange.
    expect(turn2.commentThreads[0]?.messages.map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
    expect(
      turn2.commentCardsByUserMessageId.get("u2")?.[0]?.exchange.map((m) => m.id),
    ).toEqual(["m3"]);
    expect(turn2.commentThreadStatus(multiTurnThread)).toBe("replying");

    // Turn 2 ends without its own reply: the thread stays unanswered.
    const noReply = project(messages, {
      commentThreads: [multiTurnThread],
      activeTurnThreadIds: [],
      commentTurnUserMessageIdByThreadId: { t1: "u2" },
      isRunning: false,
    });
    expect(noReply.commentThreads[0]?.messages.map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
    expect(noReply.commentThreadStatus(multiTurnThread)).toBe("no_reply");

    // Turn 2's own reply projects under u2.
    const withReply = project(
      [
        ...messages,
        assistantMsg("a3", "", [replyCall("tc2", "t1", "Resp 2")]),
        toolMsg("r2", "tc2", "Reply recorded"),
      ],
      {
        commentThreads: [multiTurnThread],
        activeTurnThreadIds: ["t1"],
        commentTurnUserMessageIdByThreadId: { t1: "u2" },
        isRunning: true,
      },
    );
    const reply = withReply.commentThreads[0]?.messages.find(
      (m) => m.id === "reply-tc2",
    );
    expect(reply).toMatchObject({
      author: "agent",
      text: "Resp 2",
      userMessageId: "u2",
    });
    expect(withReply.commentThreadStatus(multiTurnThread)).toBe("answered");
  });

  it("treats a snapshot tool message with isError=true as an errored call and never projects it as a reply", () => {
    const thread = commentThread();
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1", "", [replyCall("tc1", "t1", "Rejected")]),
      {
        id: "r1",
        role: "tool",
        toolCallId: "tc1",
        content: "Comment thread is not part of the active turn.",
        isError: true,
      } as Message,
    ], {
      commentThreads: [thread],
      activeTurnThreadIds: ["t1"],
      isRunning: true,
    });
    expect(projection.commentThreads[0]?.messages).toHaveLength(1);
    const step = onlyCycle(projection).cycle.steps[0];
    if (step?.kind !== "tool") throw new Error("expected tool step");
    expect(step.group.status).toBe("error");
  });
});

describe("selectAbandonedBranch", () => {
  it("reports nothing abandoned without an edit or a matching user block", () => {
    const projection = project([userMsg("u1"), assistantMsg("a1", "answer")]);
    for (const editingMessageId of [undefined, null, "missing"]) {
      const branch = selectAbandonedBranch(projection, editingMessageId);
      expect(branch.editedBlockIndex).toBe(-1);
      expect(branch.discardedMessageCount).toBe(0);
      expect(branch.isAbandoned(0)).toBe(false);
      expect(branch.isAbandoned(1)).toBe(false);
    }
  });

  it("dims the whole suffix including cycles but counts only user and response messages", () => {
    const projection = project([
      userMsg("u1"),
      reasoningMsg("r1", "plan"),
      assistantMsg("a1", "", [bashCall("t1", "ls")]),
      assistantMsg("a2", "answer one"),
      userMsg("u2"),
      reasoningMsg("r2", "think again"),
      assistantMsg("a3", "", [bashCall("t2", "pwd")]),
      assistantMsg("a4", "answer two"),
      userMsg("u3"),
      reasoningMsg("r3", "only thinking"),
      assistantMsg("a5", ""),
    ]);

    const branch = selectAbandonedBranch(projection, "u1");
    expect(branch.editedBlockIndex).toBe(0);
    expect(branch.isAbandoned(0)).toBe(false);
    for (let index = 1; index < projection.blocks.length; index++) {
      expect(branch.isAbandoned(index)).toBe(true);
    }

    const dimmedMessages = projection.blocks
      .slice(branch.abandonedStartIndex)
      .filter((block) => block.kind === "user" || block.kind === "response");
    const dimmedCycles = projection.blocks
      .slice(branch.abandonedStartIndex)
      .filter((block) => block.kind === "cycle");
    expect(dimmedCycles.length).toBeGreaterThan(0);
    expect(branch.discardedMessageCount).toBe(dimmedMessages.length);
    expect(branch.discardedMessageCount).toBe(4);

    // Editing a middle turn keeps earlier blocks undimmed.
    const second = selectAbandonedBranch(projection, "u2");
    const u2Index = projection.blocks.findIndex(
      (block) => block.kind === "user" && block.message.id === "u2",
    );
    expect(second.editedBlockIndex).toBe(u2Index);
    expect(second.isAbandoned(u2Index)).toBe(false);
    expect(second.isAbandoned(u2Index + 1)).toBe(true);
    expect(second.discardedMessageCount).toBe(2);
  });

  it("dims a trailing cycle-only turn without counting it as a discarded message", () => {
    const projection = project([
      userMsg("u1"),
      assistantMsg("a1", "answer"),
      userMsg("u2"),
      reasoningMsg("a2-reason", "only thinking"),
      assistantMsg("a2", ""),
    ]);
    const branch = selectAbandonedBranch(projection, "u2");
    const lastIndex = projection.blocks.length - 1;
    expect(projection.blocks[lastIndex]?.kind).toBe("cycle");
    expect(branch.isAbandoned(lastIndex)).toBe(true);
    expect(branch.discardedMessageCount).toBe(0);
  });
});
