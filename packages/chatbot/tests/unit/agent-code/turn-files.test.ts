import { EventType, type BaseEvent } from "@ag-ui/client";
import { describe, it, expect } from "vitest";
import {
  FILES_CHANGED_EVENT,
  filesChangedFromEvent,
  pruneTurnFilesMap,
  turnFilesMapFromRecord,
  type TurnChangedFile,
} from "@/lib/features/code/turn-files";

function filesChangedEvent(value: unknown): BaseEvent {
  return {
    type: EventType.CUSTOM,
    name: FILES_CHANGED_EVENT,
    value,
  } as BaseEvent;
}

describe("filesChangedFromEvent", () => {
  it("returns null for unrelated events", () => {
    expect(
      filesChangedFromEvent({ type: EventType.RUN_FINISHED } as BaseEvent),
    ).toBeNull();
    expect(
      filesChangedFromEvent({
        type: EventType.CUSTOM,
        name: "coding_agent_cursor",
        value: { seq: 1 },
      } as BaseEvent),
    ).toBeNull();
  });

  it("extracts valid files and optional assistantMessageId", () => {
    expect(
      filesChangedFromEvent(
        filesChangedEvent({
          runId: "r1",
          assistantMessageId: "pk-a1",
          files: [
            { path: "src/a.ts", status: "modified" },
            { path: "new.ts", status: "untracked" },
          ],
        }),
      ),
    ).toEqual({
      assistantMessageId: "pk-a1",
      files: [
        { path: "src/a.ts", status: "modified" },
        { path: "new.ts", status: "untracked" },
      ],
    });
  });

  it("omits assistantMessageId when absent or blank (rollout compatibility)", () => {
    expect(
      filesChangedFromEvent(
        filesChangedEvent({
          runId: "r1",
          files: [{ path: "src/a.ts", status: "modified" }],
        }),
      ),
    ).toEqual({
      files: [{ path: "src/a.ts", status: "modified" }],
    });
    expect(
      filesChangedFromEvent(
        filesChangedEvent({
          runId: "r1",
          assistantMessageId: "   ",
          files: [{ path: "src/a.ts", status: "modified" }],
        }),
      ),
    ).toEqual({
      files: [{ path: "src/a.ts", status: "modified" }],
    });
  });

  it("drops malformed entries and defaults unknown statuses", () => {
    expect(
      filesChangedFromEvent(
        filesChangedEvent({
          files: [
            { path: "../evil.ts", status: "modified" },
            { path: "/abs.ts", status: "modified" },
            { path: 42, status: "modified" },
            null,
            { path: "ok.ts", status: "mystery" },
          ],
        }),
      ),
    ).toEqual({
      files: [{ path: "ok.ts", status: "modified" }],
    });
  });

  it("returns null for a malformed payload", () => {
    expect(filesChangedFromEvent(filesChangedEvent(null))).toBeNull();
    expect(filesChangedFromEvent(filesChangedEvent({ files: "x" }))).toBeNull();
  });
});

describe("turnFilesMapFromRecord", () => {
  it("hydrates valid entries and drops unsafe paths or empty buckets", () => {
    const map = turnFilesMapFromRecord({
      "pk-a1": [
        { path: "src/a.ts", status: "modified" },
        { path: "../escape.ts", status: "added" },
      ],
      "pk-a2": [{ path: "src/b.ts", status: "unknown-status" }],
      "pk-empty": [{ path: "/abs.ts", status: "modified" }],
      "   ": [{ path: "src/c.ts", status: "added" }],
    });

    expect(map).toEqual(
      new Map<string, TurnChangedFile[]>([
        ["pk-a1", [{ path: "src/a.ts", status: "modified" }]],
        ["pk-a2", [{ path: "src/b.ts", status: "modified" }]],
      ]),
    );
  });

  it("returns an empty map for missing or non-record inputs", () => {
    expect(turnFilesMapFromRecord(undefined).size).toBe(0);
    expect(turnFilesMapFromRecord(null).size).toBe(0);
    expect(turnFilesMapFromRecord([]).size).toBe(0);
  });
});

describe("pruneTurnFilesMap", () => {
  it("drops entries not in survivingIds and keeps reference stability when unchanged", () => {
    const original = new Map<string, TurnChangedFile[]>([
      ["pk-a1", [{ path: "a.ts", status: "modified" }]],
      ["pk-a2", [{ path: "b.ts", status: "added" }]],
    ]);

    expect(pruneTurnFilesMap(original, new Set(["pk-a1", "pk-a2"]))).toBe(original);

    const pruned = pruneTurnFilesMap(original, new Set(["pk-a1", "pk-u1"]));
    expect(pruned).toEqual(
      new Map<string, TurnChangedFile[]>([
        ["pk-a1", [{ path: "a.ts", status: "modified" }]],
      ]),
    );
  });
});
