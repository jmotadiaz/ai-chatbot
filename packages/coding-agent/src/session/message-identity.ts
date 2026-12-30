import {
  SessionManager,
  type ExtensionContext,
  type NewSessionOptions,
} from "@earendil-works/pi-coding-agent";
import { getTraceLogger } from "tracing";
import type { CommentInput } from "../protocol";

/** Roles that must carry a worker-minted `messageId` before reaching persistence. */
const CORE_MESSAGE_ROLES = new Set(["user", "assistant", "toolResult"]);

/** Minimal session-message entry shape accepted by `readPersistedMessageId`. */
export interface PersistedMessageEntryLike {
  id: string;
  message?: unknown;
}

/** Pending initial-prompt user identity registered when a Turn opens. */
export interface PendingPromptUser {
  readonly id: string;
  readonly clientPromptText?: string;
  readonly commentInputs?: readonly CommentInput[];
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function canAssignProperty(target: object, key: string): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor) {
    return Boolean(descriptor.writable) || typeof descriptor.set === "function";
  }
  return Object.isExtensible(target);
}

/**
 * Read the persisted `messageId` stamped on a Pi message object, if present
 * and non-empty.
 */
export function readMessageId(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  return nonEmptyString((message as { messageId?: unknown }).messageId);
}

/**
 * Read the immutable primary key of a persisted `SessionMessageEntry` without
 * regenerating or deriving anything:
 *   `entry.message.messageId ?? entry.message.clientMessageId ?? entry.id`.
 *
 * Falls back to `clientMessageId` and then Pi's persisted `entry.id` so
 * historical JSONL sessions written before `messageId` keep stable ids.
 */
export function readPersistedMessageId(entry: PersistedMessageEntryLike): string {
  const msg =
    entry.message && typeof entry.message === "object"
      ? (entry.message as { messageId?: unknown; clientMessageId?: unknown })
      : undefined;
  return nonEmptyString(msg?.messageId) ?? nonEmptyString(msg?.clientMessageId) ?? entry.id;
}

/**
 * Stamp `messageId` on a Pi message object. Mutates in place when extensible
 * (preserving object identity for `user` messages in `pi-agent-core`), or
 * returns a shallow copy `{ ...message, messageId: id }` if frozen/sealed.
 */
export function stampMessageId<T extends object>(
  message: T,
  id: string,
): T & { messageId: string } {
  if (canAssignProperty(message, "messageId")) {
    (message as T & { messageId: string }).messageId = id;
    return message as T & { messageId: string };
  }
  return { ...message, messageId: id };
}

/**
 * Stamp `clientPromptText` on a Pi user message object. Mutates in place when
 * extensible, or returns a shallow copy if frozen/sealed.
 */
export function stampClientPromptText<T extends object>(
  message: T,
  clientPromptText: string,
): T & { clientPromptText: string } {
  if (canAssignProperty(message, "clientPromptText")) {
    (message as T & { clientPromptText: string }).clientPromptText = clientPromptText;
    return message as T & { clientPromptText: string };
  }
  return { ...message, clientPromptText };
}

/**
 * Stamp normalized `commentInputs` on a Pi user message object. Mutates in
 * place when extensible, or returns a shallow copy if frozen/sealed.
 */
export function stampCommentInputs<T extends object>(
  message: T,
  commentInputs: readonly CommentInput[],
): T & { commentInputs: CommentInput[] } {
  const copy = commentInputs.map((input) => ({
    ...input,
    anchor: { ...input.anchor },
  }));
  if (canAssignProperty(message, "commentInputs")) {
    (message as T & { commentInputs: CommentInput[] }).commentInputs = copy;
    return message as T & { commentInputs: CommentInput[] };
  }
  return { ...message, commentInputs: copy };
}

/**
 * Per-session in-flight message identity coordinator.
 *
 * One instance lives 1:1 with each gated `SessionManager` (bound via a private
 * `WeakMap`, with zero process-global state). Shared between the first-party
 * `message-identity` extension hooks, `TurnCollector`, and `PiToAguiTranslator`
 * so live streaming events and persisted JSONL rows carry the exact same PK.
 */
export class SessionMessageIdentity {
  private pendingPromptUser: PendingPromptUser | null = null;
  private activeAssistantId: string | null = null;
  private readonly toolResultIds = new Map<string, string>();

  setPendingPromptUser(
    id: string,
    clientPromptText?: string,
    commentInputs?: readonly CommentInput[],
  ): void {
    this.pendingPromptUser = {
      id,
      clientPromptText,
      ...(commentInputs && commentInputs.length > 0 ? { commentInputs } : {}),
    };
  }

  consumePendingPromptUser(): PendingPromptUser | null {
    const pending = this.pendingPromptUser;
    this.pendingPromptUser = null;
    return pending;
  }

  startAssistant(id: string = crypto.randomUUID()): string {
    this.activeAssistantId = id;
    return id;
  }

  currentAssistantId(): string | null {
    return this.activeAssistantId;
  }

  takeActiveAssistantId(): string | null {
    const id = this.activeAssistantId;
    this.activeAssistantId = null;
    return id;
  }

  getOrCreateToolResultId(realToolCallId: string): string {
    const existing = this.toolResultIds.get(realToolCallId);
    if (existing) return existing;
    const id = crypto.randomUUID();
    this.toolResultIds.set(realToolCallId, id);
    return id;
  }

  takeToolResultId(realToolCallId: string): string | null {
    const id = this.toolResultIds.get(realToolCallId) ?? null;
    if (id !== null) {
      this.toolResultIds.delete(realToolCallId);
    }
    return id;
  }

  /**
   * Clear all in-flight per-turn state (pending initial user prompt, active
   * assistant stream id, and pending tool-result ids) so aborted or failed
   * turns can never leak stale ids into subsequent turns.
   */
  resetTurn(): void {
    this.pendingPromptUser = null;
    this.activeAssistantId = null;
    this.toolResultIds.clear();
  }
}

const sessionIdentities = new WeakMap<object, SessionMessageIdentity>();

/**
 * Resolve the `SessionMessageIdentity` bound to a gated `SessionManager` (or
 * its `ReadonlySessionManager` view inside extension hooks).
 */
export function getSessionMessageIdentity(
  sessionManager: ExtensionContext["sessionManager"] | SessionManager | null | undefined,
): SessionMessageIdentity | undefined {
  if (!sessionManager || typeof sessionManager !== "object") return undefined;
  return sessionIdentities.get(sessionManager);
}

/**
 * Attach the append-only persistence gate (`NOT NULL` + `UNIQUE` fail-fast)
 * and 1:1 `SessionMessageIdentity` coordinator to a `SessionManager` instance.
 *
 * Idempotent: calling this more than once on the same `SessionManager` returns
 * the existing `SessionMessageIdentity` without double-wrapping `appendMessage`.
 */
export function attachMessageIdentityGate(
  sessionManager: SessionManager,
): SessionMessageIdentity {
  const existing = sessionIdentities.get(sessionManager);
  if (existing) return existing;

  const identity = new SessionMessageIdentity();
  sessionIdentities.set(sessionManager, identity);

  // Seed with every message entry already present in the session (tolerating
  // duplicate historical `clientMessageId`s from pre-ADR-0019 Message Edits).
  const knownIds = new Set<string>();
  if (typeof sessionManager.getEntries === "function") {
    for (const entry of sessionManager.getEntries()) {
      if (entry.type === "message") {
        knownIds.add(readPersistedMessageId(entry));
      }
    }
  }

  if (typeof sessionManager.appendMessage === "function") {
    const originalAppendMessage = sessionManager.appendMessage.bind(sessionManager);

    sessionManager.appendMessage = ((
      message: Parameters<SessionManager["appendMessage"]>[0],
    ) => {
      const log = getTraceLogger("worker");
      const sessionId =
        typeof sessionManager.getSessionId === "function"
          ? sessionManager.getSessionId()
          : undefined;
      const role =
        message && typeof message === "object" && "role" in message
          ? String((message as { role?: unknown }).role)
          : undefined;

      let id = readMessageId(message);
      let messageToPersist = message;

      // NOT NULL invariant: every persisted SessionMessageEntry carries an
      // immutable `messageId`. Core roles without an id indicate a missed hook
      // and log a warning; non-core roles (`system`, `bashExecution`, third-
      // party extensions) receive a generated UUID silently.
      if (!id) {
        if (role && CORE_MESSAGE_ROLES.has(role)) {
          log.warn("session.message_id_missing_at_persist", {
            sessionId,
            role,
          });
        }
        id = crypto.randomUUID();
        messageToPersist = stampMessageId(message, id);
      }

      // UNIQUE invariant (fail-fast): the Worker is the sole PK generator, so
      // a duplicate `messageId` is always an internal bug. Reject before
      // writing to memory or JSONL.
      if (knownIds.has(id)) {
        log.error("session.duplicate_message_id_at_persist", {
          sessionId,
          role,
          messageId: id,
        });
        throw new Error(
          `Duplicate messageId "${id}" rejected before persisting to session ${sessionId ?? "<unknown>"}`,
        );
      }

      const entryId = originalAppendMessage(messageToPersist);
      knownIds.add(id);
      return entryId;
    }) as SessionManager["appendMessage"];
  }

  return identity;
}

/**
 * Single Worker entry point for creating a new persisted `SessionManager`
 * with the message-identity persistence gate attached.
 */
export function createSessionManager(
  cwd: string,
  sessionDir?: string,
  options?: NewSessionOptions,
): SessionManager {
  const sessionManager = SessionManager.create(cwd, sessionDir, options);
  attachMessageIdentityGate(sessionManager);
  return sessionManager;
}

/**
 * Single Worker entry point for opening an existing persisted `SessionManager`
 * from disk with the message-identity persistence gate attached.
 */
export function openSessionManager(
  sessionFile: string,
  sessionDir?: string,
  cwdOverride?: string,
): SessionManager {
  const sessionManager = SessionManager.open(sessionFile, sessionDir, cwdOverride);
  attachMessageIdentityGate(sessionManager);
  return sessionManager;
}
