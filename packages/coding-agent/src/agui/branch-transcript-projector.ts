import { reasoningMessageId } from "./message-ids";
import { splitAttachedFiles } from "../runtime/attached-files";
import {
  readPersistedMessageId,
  type PersistedMessageEntryLike,
} from "../session/message-identity";
import type { TurnChangedFile, TurnFileStatus } from "../session/turn-git-state";
import type { CommentThread } from "../protocol";
import {
  applyAgentCommentReply,
  applyCommentInputs,
  applyCommentResolution,
  parseCommentInputs,
  stripAppendedCommentBlocks,
} from "../session/comment-threads";

/** Pi `CustomEntry.customType` used to persist per-turn changed files on the active branch. */
export const TURN_FILES_CUSTOM_TYPE = "turn_files" as const;

/** Pi `CustomEntry.customType` used to persist thread resolutions on the active branch. */
export const COMMENT_THREAD_RESOLVED_CUSTOM_TYPE = "comment_thread_resolved" as const;

/** Persisted payload stored in a `custom("turn_files")` Pi session entry. */
export interface TurnFilesCustomEntryData {
  runId?: string;
  assistantMessageId: string;
  files: TurnChangedFile[];
}

/** Location of a user message in the Pi session tree. */
export interface UserMessageEntry {
  entryId: string;
  parentId: string | null;
}

/** Structural Pi `SessionEntry` view consumed by branch projection helpers. */
export interface BranchEntryLike extends PersistedMessageEntryLike {
  type: string;
  parentId?: string | null;
  customType?: string;
  data?: unknown;
}

/** Structural Pi `SessionManager` view for active-branch reads. */
export interface BranchSessionManagerLike {
  getBranch: () => ReadonlyArray<BranchEntryLike>;
}

/**
 * Structural view of a Pi `AgentSession` needed for transcript projection.
 * Kept narrow so tests can pass lightweight mocks without instantiating the
 * full runtime.
 */
export interface BranchTranscriptSession {
  /** Compaction-aware LLM context (fallback when no session manager is attached in mocks). */
  messages: ReadonlyArray<unknown>;
  sessionManager?: {
    getBranch?: () => ReadonlyArray<BranchEntryLike>;
  };
}

/** Single-pass projection of the active branch (root -> leaf order). */
export interface BranchTranscriptProjection {
  /** AG-UI messages with their persisted immutable ids. */
  messages: Array<any>;
  /** Lookup map from persisted user `messageId` to its Pi tree entry location. */
  userEntriesById: Map<string, UserMessageEntry>;
  /** Changed files keyed by the anchored `assistantMessageId` on the active branch. */
  turnFiles: Record<string, TurnChangedFile[]>;
  /** Comment threads projected from the active branch in chronological order. */
  commentThreads: CommentThread[];
}

export interface ProjectBranchTranscriptOptions {
  /**
   * Stop strictly before this Pi entry id (root -> leaf order). Used to
   * validate a Message Edit against the surviving branch prefix before
   * `navigateTree` rewinds the session.
   */
  beforeEntryId?: string;
}

const VALID_TURN_FILE_STATUSES = new Set<TurnFileStatus>([
  "modified",
  "added",
  "deleted",
  "renamed",
  "untracked",
]);

/**
 * Plain-text extraction for a Pi user message's content. Shared by branch
 * projection and the turn collector so delivered queued messages render the
 * exact same text as transcript reloads.
 */
export function extractUserMessageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((c: unknown) => (c as { type?: string }).type === "text")
      .map((c: unknown) => (c as { text?: string }).text ?? "")
      .join("\n");
  }
  return "";
}

function parseTurnFilesEntry(
  data: unknown,
): { assistantMessageId: string; files: TurnChangedFile[] } | undefined {
  if (!data || typeof data !== "object") return undefined;
  const record = data as { assistantMessageId?: unknown; files?: unknown };
  if (
    typeof record.assistantMessageId !== "string" ||
    record.assistantMessageId.trim().length === 0 ||
    !Array.isArray(record.files)
  ) {
    return undefined;
  }

  const files: TurnChangedFile[] = [];
  for (const item of record.files) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as { path?: unknown; status?: unknown };
    if (
      typeof candidate.path === "string" &&
      candidate.path.length > 0 &&
      typeof candidate.status === "string" &&
      VALID_TURN_FILE_STATUSES.has(candidate.status as TurnFileStatus)
    ) {
      files.push({
        path: candidate.path,
        status: candidate.status as TurnFileStatus,
      });
    }
  }

  if (files.length === 0) return undefined;
  return { assistantMessageId: record.assistantMessageId, files };
}

function projectMessageInto(
  entry: PersistedMessageEntryLike,
  outMessages: Array<any>,
  commentThreads: CommentThread[],
): void {
  const msg = entry.message as Record<string, any> | undefined;
  if (!msg || typeof msg !== "object") return;

  if (msg.role === "user") {
    const id = readPersistedMessageId(entry);
    const hasCommentInputs =
      Array.isArray(msg.commentInputs) && msg.commentInputs.length > 0;
    if (hasCommentInputs) {
      applyCommentInputs(commentThreads, parseCommentInputs(msg.commentInputs), id);
    }
    const rawText =
      typeof msg.content === "string"
        ? msg.content
        : extractUserMessageText(msg.content);
    const piImages = Array.isArray(msg.content)
      ? msg.content.filter((c: any) => c && c.type === "image")
      : [];
    // Comment XML is appended after the expanded/attachment-inlined prompt;
    // never scan its content for attached-file fences.
    const rawForAttached = hasCommentInputs
      ? stripAppendedCommentBlocks(rawText)
      : rawText;
    const { text, docs } = splitAttachedFiles(rawForAttached);
    const displayText =
      typeof msg.clientPromptText === "string" ? msg.clientPromptText : text;

    if (piImages.length === 0 && docs.length === 0) {
      outMessages.push({ id, role: "user", content: displayText });
    } else {
      const parts: unknown[] = [];
      if (displayText.trim().length > 0) {
        parts.push({ type: "text", text: displayText });
      }
      for (const img of piImages) {
        parts.push({
          type: "image",
          source: { type: "data", value: img.data, mimeType: img.mimeType },
        });
      }
      for (const doc of docs) {
        parts.push({
          type: "document",
          source: {
            type: "data",
            value: Buffer.from(doc.content, "utf8").toString("base64"),
            mimeType: doc.mimeType,
          },
          metadata: { filename: doc.filename },
        });
      }
      outMessages.push({ id, role: "user", content: parts });
    }
    return;
  }

  if (msg.role === "assistant") {
    const id = readPersistedMessageId(entry);

    if (Array.isArray(msg.content)) {
      const thinking = msg.content
        .filter((c: any) => c.type === "thinking")
        .map((c: any) => c.thinking)
        .join("\n");
      if (thinking) {
        outMessages.push({
          id: reasoningMessageId(id),
          role: "reasoning",
          content: thinking,
        });
      }
    }

    const toolCalls = Array.isArray(msg.content)
      ? msg.content
          .filter((c: any) => c.type === "toolCall")
          .map((tc: any) => ({
            id: tc.id,
            type: "function",
            function: {
              name: tc.name,
              arguments:
                typeof tc.arguments === "string"
                  ? tc.arguments
                  : JSON.stringify(tc.arguments),
            },
          }))
      : undefined;

    const text = Array.isArray(msg.content)
      ? msg.content
          .filter((c: any) => c.type === "text")
          .map((c: any) => c.text)
          .join("\n")
      : typeof msg.content === "string"
        ? msg.content
        : "";

    outMessages.push({
      id,
      role: "assistant",
      content: text,
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    });
    return;
  }

  if (msg.role === "toolResult") {
    const id = readPersistedMessageId(entry);
    if (msg.toolName === "reply_to_comment" && msg.isError !== true) {
      applyAgentCommentReply(commentThreads, msg.details);
    }
    outMessages.push({
      id,
      role: "tool",
      toolCallId: msg.toolCallId,
      content: Array.isArray(msg.content)
        ? msg.content
            .filter((c: any) => c.type === "text")
            .map((c: any) => c.text)
            .join("\n")
        : typeof msg.content === "string"
          ? msg.content
          : "",
      ...(msg.isError === true ? { isError: true } : {}),
    });
  }
  // All other message roles (including Pi 1.10+ `role: "system"`,
  // `bashExecution`, `compactionSummary`, etc.) are ignored cleanly.
}

/**
 * Single-pass projection of the ACTIVE branch (`sessionManager.getBranch()`,
 * which Pi returns in root -> leaf order).
 *
 * `session.messages` is the compaction-aware LLM context: after a compaction it
 * collapses everything before `firstKeptEntryId` into a `compactionSummary`.
 * Because the Pi session file is append-only, `getBranch()` still carries every
 * pre-compaction message and `custom("turn_files")` entry on the active path
 * while automatically excluding entries left on Abandoned Branches after
 * `navigateTree`.
 *
 * Message identity is a pure read via `readPersistedMessageId(entry)`
 * (`messageId ?? clientMessageId ?? entry.id`): no timestamp derivation and no
 * `IdDeduper`. Falls back to `session.messages` when no `sessionManager` is
 * attached (lightweight unit-test mocks).
 */
export function projectBranchTranscript(
  session: BranchTranscriptSession,
  options: ProjectBranchTranscriptOptions = {},
): BranchTranscriptProjection {
  const messages: Array<any> = [];
  const userEntriesById = new Map<string, UserMessageEntry>();
  const turnFiles: Record<string, TurnChangedFile[]> = {};
  const commentThreads: CommentThread[] = [];

  const branch = session.sessionManager?.getBranch?.();
  if (!branch) {
    session.messages.forEach((message, index) => {
      projectMessageInto(
        { id: `message-${index}`, message },
        messages,
        commentThreads,
      );
    });
    return { messages, userEntriesById, turnFiles, commentThreads };
  }

  for (const entry of branch) {
    if (options.beforeEntryId !== undefined && entry.id === options.beforeEntryId) {
      break;
    }
    if (entry.type === "message" && entry.message && typeof entry.message === "object") {
      const role = (entry.message as { role?: unknown }).role;
      if (role === "user") {
        const id = readPersistedMessageId(entry);
        if (!userEntriesById.has(id)) {
          userEntriesById.set(id, {
            entryId: entry.id,
            parentId: entry.parentId ?? null,
          });
        }
      }
      projectMessageInto(entry, messages, commentThreads);
      continue;
    }

    if (entry.type === "custom" && entry.customType === TURN_FILES_CUSTOM_TYPE) {
      const parsed = parseTurnFilesEntry(entry.data);
      if (parsed) {
        turnFiles[parsed.assistantMessageId] = parsed.files;
      }
      continue;
    }

    if (
      entry.type === "custom" &&
      entry.customType === COMMENT_THREAD_RESOLVED_CUSTOM_TYPE
    ) {
      applyCommentResolution(commentThreads, entry.data);
    }
  }

  return { messages, userEntriesById, turnFiles, commentThreads };
}

/**
 * Map a persisted user `messageId` back to its Pi tree entry location on the
 * active branch (`manager.getBranch()`, root -> leaf order).
 *
 * Shares `readPersistedMessageId(entry)` with `projectBranchTranscript` so
 * Message Edit resolution and transcript rendering agree on every message
 * (including pre-compaction turns and historical JSONL sessions) without
 * base64-encoding attachments during rewind.
 */
export function findUserEntryById(
  manager: BranchSessionManagerLike,
  messageId: string,
): UserMessageEntry | undefined {
  for (const entry of manager.getBranch()) {
    if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") {
      continue;
    }
    if ((entry.message as { role?: unknown }).role !== "user") continue;
    if (readPersistedMessageId(entry) === messageId) {
      return {
        entryId: entry.id,
        parentId: entry.parentId ?? null,
      };
    }
  }
  return undefined;
}

/**
 * Count message entries on the active branch without decoding or base64-
 * encoding message attachments.
 */
export function countBranchMessages(manager: BranchSessionManagerLike): number {
  let count = 0;
  for (const entry of manager.getBranch()) {
    if (entry.type === "message" && entry.message) {
      count += 1;
    }
  }
  return count;
}

/**
 * Collect the set of persisted message ids (`readPersistedMessageId`) currently
 * on the active branch (`sessionManager.getBranch()`), or `undefined` when no
 * `sessionManager.getBranch` is attached (lightweight unit-test mocks).
 */
export function collectBranchMessageIds(
  session: BranchTranscriptSession,
): Set<string> | undefined {
  const branch = session.sessionManager?.getBranch?.();
  if (!branch) return undefined;
  const persistedIds = new Set<string>();
  for (const entry of branch) {
    if (entry && entry.type === "message") {
      persistedIds.add(readPersistedMessageId(entry));
    }
  }
  return persistedIds;
}

/**
 * Locate the persisted `details.subSessionId` for a `subagent` tool call on the
 * active branch (root -> leaf order), falling back to `session.messages` when
 * no `sessionManager` is attached.
 */
export function findSubagentSessionIdInBranch(
  session: BranchTranscriptSession,
  toolCallId: string,
): string | undefined {
  const readSubSessionId = (message: unknown): string | undefined => {
    if (!message || typeof message !== "object") return undefined;
    const msg = message as {
      role?: unknown;
      toolCallId?: unknown;
      details?: { subSessionId?: unknown };
    };
    if (msg.role !== "toolResult" || msg.toolCallId !== toolCallId) {
      return undefined;
    }
    return typeof msg.details?.subSessionId === "string" &&
      msg.details.subSessionId.length > 0
      ? msg.details.subSessionId
      : undefined;
  };

  const branch = session.sessionManager?.getBranch?.();
  if (!branch) {
    for (const message of session.messages) {
      const found = readSubSessionId(message);
      if (found) return found;
    }
    return undefined;
  }

  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const found = readSubSessionId(entry.message);
    if (found) return found;
  }
  return undefined;
}
