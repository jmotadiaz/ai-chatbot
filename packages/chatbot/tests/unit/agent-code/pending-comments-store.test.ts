import { describe, expect, it, vi } from "vitest";
import {
  createPendingCommentsStore,
  type PendingCommentsStorage,
} from "@/lib/features/code/pending-comments-store";
import type {
  FilePendingComment,
  ResponsePendingComment,
} from "@/lib/features/code/pending-comments/types";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: PendingCommentsStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  return { storage, values };
}

function fileComment(
  overrides: Partial<FilePendingComment> = {},
): FilePendingComment {
  return {
    id: "c1",
    file: "src/a.ts",
    startLine: 3,
    endLine: 3,
    lineText: "const x = 1;",
    text: "fix this",
    createdAt: 1,
    ...overrides,
  };
}

function responseComment(
  overrides: Partial<ResponsePendingComment> = {},
): ResponsePendingComment {
  return {
    id: "rc1",
    kind: "response",
    messageId: "a-1",
    turnNumber: 1,
    startLine: 7,
    endLine: 8,
    lineText: "const y = 2;",
    text: "rename y",
    createdAt: 2,
    ...overrides,
  };
}

describe("createPendingCommentsStore", () => {
  it("reads persisted drafts synchronously on creation under the session key", () => {
    const stored = [fileComment()];
    const { storage, values } = memoryStorage({
      "coding-agent:comments:s1": JSON.stringify(stored),
    });

    const store = createPendingCommentsStore("s1", { storage });

    expect(store.getSnapshot().comments).toEqual(stored);
    expect(values.get("coding-agent:comments:s1")).toBe(JSON.stringify(stored));
  });

  it("returns a shared empty constant snapshot for server rendering", () => {
    const { storage } = memoryStorage({
      "coding-agent:comments:s1": JSON.stringify([fileComment()]),
    });
    const storeA = createPendingCommentsStore("s1", { storage });
    const storeB = createPendingCommentsStore("s2", { storage });

    const serverSnapshot = storeA.getServerSnapshot();
    expect(serverSnapshot.comments).toEqual([]);
    expect(serverSnapshot.byMessageId.size).toBe(0);
    expect(storeA.getServerSnapshot()).toBe(serverSnapshot);
    expect(storeB.getServerSnapshot()).toBe(serverSnapshot);
    expect(storeA.getSnapshot()).not.toBe(serverSnapshot);
  });

  it("upserts by id and replaces in place without duplicating", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    const original = fileComment();
    store.upsert(original);
    const updated = { ...original, text: "updated" };

    store.upsert(updated);

    expect(store.getSnapshot().comments).toEqual([updated]);
  });

  it("upserts by matching anchor for file and response comments", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    store.upsert(fileComment());
    store.upsert(fileComment({ id: "c2", text: "same anchor" }));

    expect(store.getSnapshot().comments).toEqual([
      fileComment({ id: "c2", text: "same anchor" }),
    ]);

    store.upsert(responseComment());
    store.upsert(responseComment({ id: "rc2", text: "same response anchor" }));

    expect(store.getSnapshot().comments).toEqual([
      fileComment({ id: "c2", text: "same anchor" }),
      responseComment({ id: "rc2", text: "same response anchor" }),
    ]);
  });

  it("replaces one entry and removes divergent id/anchor matches without duplicate ids", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    const sameIdOtherAnchor = fileComment({
      id: "dup",
      file: "src/a.ts",
      startLine: 3,
      endLine: 3,
      text: "same id",
    });
    const otherIdSameAnchor = fileComment({
      id: "other",
      file: "src/a.ts",
      startLine: 10,
      endLine: 10,
      text: "same anchor",
    });
    const untouched = fileComment({
      id: "keep",
      file: "src/b.ts",
      startLine: 1,
      endLine: 1,
      text: "keep",
    });
    store.upsert(sameIdOtherAnchor);
    store.upsert(otherIdSameAnchor);
    store.upsert(untouched);

    const incoming = fileComment({
      id: "dup",
      file: "src/a.ts",
      startLine: 10,
      endLine: 10,
      text: "incoming",
    });
    store.upsert(incoming);

    const comments = store.getSnapshot().comments;
    expect(comments).toEqual([incoming, untouched]);
    expect(comments.map((c) => c.id)).toEqual(["dup", "keep"]);
    expect(new Set(comments.map((c) => c.id)).size).toBe(comments.length);
    expect(store.getSnapshot().byFile.get("src/a.ts")).toEqual([incoming]);
    expect(store.getSnapshot().byFileAndStartLine.get("src/a.ts")?.has(3)).toBe(
      false,
    );
    expect(
      store.getSnapshot().byFileAndStartLine.get("src/a.ts")?.get(10),
    ).toEqual(incoming);
  });

  it("replaces a legacy single-line comment edited into a range when id is preserved", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    const legacy = fileComment({ id: "legacy", startLine: 5, endLine: 5 });
    store.upsert(legacy);

    store.upsert(
      fileComment({
        id: legacy.id,
        startLine: 5,
        endLine: 9,
        text: "range now",
      }),
    );

    expect(store.getSnapshot().comments).toEqual([
      fileComment({
        id: "legacy",
        startLine: 5,
        endLine: 9,
        text: "range now",
      }),
    ]);
    expect(store.getSnapshot().byFileAndStartLine.get("src/a.ts")?.get(5)?.endLine).toBe(9);
  });

  it("removes by id and clears, persisting each mutation", () => {
    const { storage, values } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    store.upsert(fileComment({ id: "a" }));
    store.upsert(fileComment({ id: "b", startLine: 10, endLine: 10 }));

    expect(JSON.parse(values.get("coding-agent:comments:s1") ?? "[]")).toHaveLength(2);

    store.remove("a");
    expect(store.getSnapshot().comments.map((c) => c.id)).toEqual(["b"]);
    expect(JSON.parse(values.get("coding-agent:comments:s1") ?? "[]")).toHaveLength(1);

    store.clear();
    expect(store.getSnapshot().comments).toEqual([]);
    expect(values.has("coding-agent:comments:s1")).toBe(false);
  });

  it("removes a missing id as a true no-op", () => {
    const { storage, values } = memoryStorage();
    const setItem = vi.fn(storage.setItem);
    const removeItem = vi.fn(storage.removeItem);
    const tracked: PendingCommentsStorage = {
      getItem: storage.getItem,
      setItem,
      removeItem,
    };
    const store = createPendingCommentsStore("s1", { storage: tracked });
    const existing = fileComment();
    store.upsert(existing);
    const snapshot = store.getSnapshot();
    const persisted = values.get("coding-agent:comments:s1");
    const listener = vi.fn();
    store.subscribe(listener);
    setItem.mockClear();
    removeItem.mockClear();

    store.remove("nonexistent");

    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(snapshot);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(values.get("coding-agent:comments:s1")).toBe(persisted);
  });

  it("precomputes indexes and keeps references stable when an index is unchanged", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });

    const fileA = fileComment({ id: "fa", file: "src/a.ts", startLine: 3, endLine: 3 });
    const fileB = fileComment({ id: "fb", file: "src/b.ts", startLine: 9, endLine: 9 });
    const responseA = responseComment({ id: "ra", messageId: "m-a" });
    const responseB = responseComment({
      id: "rb",
      messageId: "m-b",
      startLine: 12,
      endLine: 12,
    });

    store.upsert(fileA);
    store.upsert(responseA);
    const first = store.getSnapshot();

    expect(first.byMessageId.get("m-a")).toEqual([responseA]);
    expect(first.byFile.get("src/a.ts")).toEqual([fileA]);
    expect(first.byFileAndStartLine.get("src/a.ts")?.get(3)).toEqual(fileA);
    expect(first.countByFile.get("src/a.ts")).toBe(1);
    expect(first.countByFile.has("src/b.ts")).toBe(false);

    // Adding a file comment leaves the response index untouched.
    store.upsert(fileB);
    const second = store.getSnapshot();
    expect(second.byMessageId).toBe(first.byMessageId);
    expect(second.byMessageId.get("m-a")).toBe(first.byMessageId.get("m-a"));
    expect(second.byFile).not.toBe(first.byFile);
    expect(second.byFile.get("src/a.ts")).toBe(first.byFile.get("src/a.ts"));
    expect(second.byFileAndStartLine.get("src/a.ts")).toBe(
      first.byFileAndStartLine.get("src/a.ts"),
    );
    expect(second.countByFile.get("src/a.ts")).toBe(1);
    expect(second.countByFile.get("src/b.ts")).toBe(1);

    // Adding a second response leaves the existing message array reference intact.
    store.upsert(responseB);
    const third = store.getSnapshot();
    expect(third.byMessageId).not.toBe(second.byMessageId);
    expect(third.byMessageId.get("m-a")).toBe(second.byMessageId.get("m-a"));
    expect(third.byMessageId.get("m-b")).toEqual([responseB]);
    expect(third.byFile).toBe(second.byFile);
    expect(third.byFileAndStartLine).toBe(second.byFileAndStartLine);
    expect(third.countByFile).toBe(second.countByFile);
  });

  it("notifies subscribers on mutation until they unsubscribe", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.upsert(fileComment());
    store.remove("c1");
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    store.clear();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("tolerates corrupted JSON, non-array payloads and storage errors", () => {
    const corrupted = memoryStorage({ "coding-agent:comments:s1": "{broken" });
    expect(
      createPendingCommentsStore("s1", { storage: corrupted.storage })
        .getSnapshot().comments,
    ).toEqual([]);

    const objectPayload = memoryStorage({
      "coding-agent:comments:s1": JSON.stringify({ nope: true }),
    });
    expect(
      createPendingCommentsStore("s1", { storage: objectPayload.storage })
        .getSnapshot().comments,
    ).toEqual([]);

    const throwingRead: PendingCommentsStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const store = createPendingCommentsStore("s1", { storage: throwingRead });
    expect(store.getSnapshot().comments).toEqual([]);
    expect(() => store.upsert(fileComment())).not.toThrow();
    expect(store.getSnapshot().comments).toEqual([fileComment()]);
    expect(() => store.clear()).not.toThrow();
    expect(store.getSnapshot().comments).toEqual([]);
  });

  it("loads legacy drafts without threadId and round-trips threadId replies", () => {
    const legacy = {
      id: "legacy-1",
      file: "src/a.ts",
      startLine: 3,
      endLine: 3,
      lineText: "const x = 1;",
      text: "legacy draft",
      createdAt: 1,
    };
    const reply = fileComment({
      id: "reply-1",
      threadId: "t1",
      text: "reply draft",
    });
    const { storage, values } = memoryStorage({
      "coding-agent:comments:s1": JSON.stringify([legacy, reply]),
    });

    const store = createPendingCommentsStore("s1", { storage });

    expect(store.getSnapshot().comments).toEqual([legacy, reply]);
    expect(store.getSnapshot().comments[0]?.threadId).toBeUndefined();
    expect(store.getSnapshot().comments[1]?.threadId).toBe("t1");
    expect(JSON.parse(values.get("coding-agent:comments:s1") ?? "[]")).toEqual([
      legacy,
      reply,
    ]);
  });

  it("merges restored comments without clobbering newer or edited local drafts", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    const editedLocal = fileComment({ id: "c1", text: "edited locally" });
    const localReply = fileComment({
      id: "reply-1",
      threadId: "t1",
      text: "local reply",
    });
    store.upsert(editedLocal);
    store.upsert(localReply);
    const listener = vi.fn();
    store.subscribe(listener);

    const restoredNew = fileComment({
      id: "c2",
      file: "src/b.ts",
      startLine: 8,
      endLine: 8,
      text: "restored new",
    });
    store.merge([
      fileComment({ id: "c1", text: "stale restored text" }),
      fileComment({
        id: "reply-other-id",
        threadId: "t1",
        text: "stale restored reply",
      }),
      fileComment({
        id: "c9",
        file: "src/a.ts",
        startLine: 3,
        endLine: 3,
        text: "same anchor restored",
      }),
      restoredNew,
    ]);

    expect(store.getSnapshot().comments).toEqual([
      editedLocal,
      localReply,
      restoredNew,
    ]);
    expect(listener).toHaveBeenCalledTimes(1);

    // A second merge of the same payload is a true no-op.
    store.merge([restoredNew]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("counts only new pending file comments in countByFile, excluding replies", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    store.upsert(fileComment({ id: "new-a", file: "src/a.ts" }));
    store.upsert(
      fileComment({
        id: "reply-a",
        file: "src/a.ts",
        startLine: 10,
        endLine: 10,
        threadId: "t1",
      }),
    );
    store.upsert(
      fileComment({
        id: "reply-b",
        file: "src/b.ts",
        startLine: 2,
        endLine: 2,
        threadId: "t2",
      }),
    );

    expect(store.getSnapshot().countByFile.get("src/a.ts")).toBe(1);
    expect(store.getSnapshot().countByFile.has("src/b.ts")).toBe(false);
  });

  it("keeps at most one pending reply per threadId, replacing the older draft", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    const first = fileComment({
      id: "reply-1",
      threadId: "t1",
      text: "first draft",
    });
    const second = fileComment({
      id: "reply-2",
      threadId: "t1",
      text: "second draft",
    });

    store.upsert(first);
    store.upsert(second);

    expect(store.getSnapshot().comments).toEqual([second]);
  });

  it("replaces overlapping new comments on the same anchor", () => {
    const { storage } = memoryStorage();
    const store = createPendingCommentsStore("s1", { storage });
    store.upsert(fileComment({ id: "a", startLine: 3, endLine: 5 }));
    const overlapping = fileComment({
      id: "b",
      startLine: 4,
      endLine: 6,
      text: "overlap",
    });

    store.upsert(overlapping);

    expect(store.getSnapshot().comments).toEqual([overlapping]);
  });

  it("supports an injected storage key override", () => {
    const { storage, values } = memoryStorage({
      "custom:key": JSON.stringify([fileComment({ id: "custom" })]),
    });
    const store = createPendingCommentsStore("s1", {
      storage,
      storageKey: "custom:key",
    });

    expect(store.getSnapshot().comments.map((c) => c.id)).toEqual(["custom"]);
    store.clear();
    expect(values.has("custom:key")).toBe(false);
  });
});
