import { describe, it, expect } from "vitest";
import type { Message } from "@ag-ui/client";
import {
  describeReActCycle,
  type ReActCycle,
} from "@/lib/features/code/react-cycles";
import type { ToolCallGroup } from "@/lib/features/code/types";

function reasoningMsg(id: string, content = "let me think"): Message {
  return { id, role: "reasoning", content } as Message;
}

function toolGroup(
  id: string,
  name: string,
  overrides: Partial<ToolCallGroup> = {},
): ToolCallGroup {
  return {
    id,
    name,
    args: "{}",
    status: "ok",
    summary: id,
    ...overrides,
  };
}

function cycleOf(
  steps: Array<Partial<ToolCallGroup> & { id: string; name: string }>,
): ReActCycle {
  const groups = steps.map((step) => toolGroup(step.id, step.name, step));
  return {
    id: "cycle:x",
    originMessageId: "x",
    steps: groups.map((group) => ({ kind: "tool" as const, id: group.id, group })),
  };
}

describe("describeReActCycle", () => {
  it("names the reasoning in flight while no tool is running", () => {
    const header = describeReActCycle(
      {
        id: "cycle:a1",
        originMessageId: "a1",
        steps: [{ kind: "reasoning", id: "a1", message: reasoningMsg("a1") }],
      },
      true,
    );
    expect(header.label).toBe("Thinking");
    expect(header.shimmer).toBe(true);
    expect(header.runningTools).toEqual([]);
  });

  it("names a single running tool with its summary", () => {
    const header = describeReActCycle(
      cycleOf([{ id: "t1", name: "bash", status: "running", summary: "pnpm test" }]),
      true,
    );
    expect(header.label).toBe("Shell pnpm test");
    expect(header.singleRunningTool).toEqual({
      name: "bash",
      summary: "pnpm test",
    });
    expect(header.shimmer).toBe(true);
  });

  it("counts parallel calls by type, pluralising repeated ones", () => {
    const header = describeReActCycle(
      cycleOf([
        { id: "t1", name: "bash", status: "running", summary: "pnpm test" },
        { id: "t2", name: "subagent", status: "running", summary: "explore" },
        { id: "t3", name: "subagent", status: "running", summary: "verify" },
      ]),
      true,
    );
    expect(header.label).toBe("3 tools: Shell; Subagents");
    expect(header.runningTools).toEqual(["Shell", "Subagent", "Subagent"]);
    expect(header.singleRunningTool).toBeUndefined();
  });

  it("shrinks the parallel label as calls finish", () => {
    const header = describeReActCycle(
      cycleOf([
        { id: "t1", name: "bash", status: "ok", summary: "pnpm test" },
        { id: "t2", name: "subagent", status: "running", summary: "explore" },
      ]),
      true,
    );
    expect(header.label).toBe("Subagent explore");
    expect(header.runningTools).toEqual(["Subagent"]);
  });

  it("reports what a finished cycle did", () => {
    const cycle: ReActCycle = {
      id: "cycle:a1",
      originMessageId: "a2",
      steps: [
        { kind: "reasoning", id: "a1", message: reasoningMsg("a1") },
        { kind: "reasoning", id: "a2", message: reasoningMsg("a2") },
        { kind: "tool", id: "t1", group: toolGroup("t1", "bash") },
        { kind: "tool", id: "t2", group: toolGroup("t2", "read") },
      ],
    };
    const header = describeReActCycle(cycle, false);
    expect(header.label).toBe("2 thoughts · 2 tools");
    expect(header.shimmer).toBe(false);
    expect(header.hasError).toBe(false);
  });

  it("omits the parts that are zero", () => {
    expect(
      describeReActCycle(
        {
          id: "cycle:a1",
          originMessageId: "a1",
          steps: [{ kind: "reasoning", id: "a1", message: reasoningMsg("a1") }],
        },
        false,
      ).label,
    ).toBe("1 thought");
    expect(
      describeReActCycle(cycleOf([{ id: "t1", name: "bash" }]), false).label,
    ).toBe("1 tool");
    expect(
      describeReActCycle(
        cycleOf([
          { id: "t1", name: "bash" },
          { id: "t2", name: "read" },
          { id: "t3", name: "edit" },
        ]),
        false,
      ).label,
    ).toBe("3 tools");
  });

  it("counts failed calls last and flags the cycle", () => {
    const header = describeReActCycle(
      {
        id: "cycle:a1",
        originMessageId: "a1",
        steps: [
          { kind: "reasoning", id: "a1", message: reasoningMsg("a1") },
          { kind: "tool", id: "t1", group: toolGroup("t1", "bash") },
          { kind: "tool", id: "t2", group: toolGroup("t2", "bash", { status: "error" }) },
        ],
      },
      false,
    );
    expect(header.label).toBe("1 thought · 2 tools · 1 error");
    expect(header.hasError).toBe(true);
  });
});
