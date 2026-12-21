import { describe, it, expect } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { assistantIdFromReasoningId, reasoningMessageId } from "../../src/agui/message-ids";
import { PiToAguiTranslator, type BaseEvent } from "../../src/agui/pi-to-agui-translator";
import { projectBranchTranscript } from "../../src/agui/branch-transcript-projector";
import { SessionMessageIdentity, stampMessageId } from "../../src/session/message-identity";

type MessageIdEvent = BaseEvent & { messageId: string };

describe("message-ids helpers", () => {
  it("reasoningMessageId projects <assistantId>-reason from an immutable assistant PK", () => {
    expect(reasoningMessageId("550e8400-e29b-41d4-a716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000-reason",
    );
  });

  it("assistantIdFromReasoningId strips -reason and leaves plain ids intact", () => {
    expect(assistantIdFromReasoningId("550e8400-e29b-41d4-a716-446655440000-reason")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
    expect(assistantIdFromReasoningId("550e8400-e29b-41d4-a716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
    expect(assistantIdFromReasoningId("-reason")).toBe("-reason");
  });
});

describe("translator and branch projector share the same persisted messageId via SessionMessageIdentity", () => {
  it("the live translator's assistant messageId and reasoning id match the projected transcript on reload", () => {
    const identity = new SessionMessageIdentity();
    const expectedId = identity.startAssistant();
    const t = new PiToAguiTranslator({ threadId: "t1", runId: "r1", identity });

    t.translate({
      type: "message_start",
      message: { role: "assistant", timestamp: 1_700_000_123_456 },
    });
    const thinkingEvents = t.translate({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan" },
    });
    const textEvents = t.translate({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "hi" },
    });

    const liveReasoningId = (thinkingEvents[0] as MessageIdEvent).messageId;
    const liveAssistantId = (textEvents[0] as MessageIdEvent).messageId;
    expect(liveAssistantId).toBe(expectedId);
    expect(liveReasoningId).toBe(reasoningMessageId(expectedId));

    const manager = SessionManager.inMemory("/tmp/message-ids-test");
    manager.appendMessage(
      stampMessageId(
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "plan" },
            { type: "text", text: "hi" },
          ],
          timestamp: 1_700_000_123_456,
        },
        identity.takeActiveAssistantId()!,
      ) as never,
    );

    const { messages } = projectBranchTranscript({ messages: [], sessionManager: manager });
    expect(messages).toEqual([
      { id: liveReasoningId, role: "reasoning", content: "plan" },
      { id: liveAssistantId, role: "assistant", content: "hi" },
    ]);
  });

  it("the live translator's tool result messageId matches the projected transcript on reload", () => {
    const identity = new SessionMessageIdentity();
    const t = new PiToAguiTranslator({ threadId: "t1", runId: "r1", identity });

    const events = t.translate({
      type: "tool_execution_end",
      toolCallId: "call_xyz",
      toolName: "bash",
      result: "ok",
      isError: false,
    });

    const toolResult = events.find((e) => e.type === "TOOL_CALL_RESULT") as MessageIdEvent;
    const manager = SessionManager.inMemory("/tmp/message-ids-test");
    manager.appendMessage(
      stampMessageId(
        {
          role: "toolResult",
          toolCallId: "call_xyz",
          content: [{ type: "text", text: "ok" }],
          timestamp: 1_700_000_123_500,
        },
        identity.takeToolResultId("call_xyz")!,
      ) as never,
    );

    const { messages } = projectBranchTranscript({ messages: [], sessionManager: manager });
    expect(messages).toHaveLength(1);
    expect(messages[0].id).toBe(toolResult.messageId);
  });
});
