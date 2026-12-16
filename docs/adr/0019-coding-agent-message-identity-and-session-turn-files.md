---
status: accepted
date: 2026-12-17
---

# Coding Agent messages carry Worker-minted immutable primary keys and persisted per-Turn files

## Context

A Coding Agent Session is backed by a Pi JSONL tree managed by `SessionManager`, which is the sole
store of transcript history (Postgres holds only the session index). Pi (`@earendil-works/pi-coding-agent`)
does not assign an id to individual messages (`UserMessage`, `AssistantMessage`, `ToolResultMessage`).
Its native `SessionEntry.id` is generated inside `SessionManager.appendMessage()` at `message_end`
and accepts no caller-supplied id, while AG-UI streaming needs a `messageId` at `message_start` and
the Coding Agent UI paints optimistic user messages on submit.

To bridge that gap, message ids were previously *derived* independently across multiple code paths:

- **Three divergent user-message derivations**: `TurnCollector` stamped `clientMessageId` only on
  the initial prompt of a Turn, while mid-Turn Pending Messages and Steerings fell back to
  `u-<timestamp>` *without* `IdDeduper` (or a random UUID when `timestamp` was absent).
  `agui-messages.ts` derived `clientMessageId ?? u-<timestamp>` with a branch-wide `IdDeduper`, and
  `message-edit-target.ts` ran a third `IdDeduper` walk to resolve Message Edit targets.
- **Divergent assistant and tool-result ids**: `PiToAguiTranslator` ran a per-Turn `IdDeduper` over
  `a-<timestamp>`, whereas transcript reloads ran a branch-wide `IdDeduper`. When a model emitted a
  tool call without an id, the translator remapped `realToolCallId → generatedId` via `toolIdMap`
  and emitted `tool-result-<generatedId>`, whereas transcript reloads produced
  `tool-result-<realToolCallId>`.
- **Duplicate ids on Message Edit**: `use-coding-agent.ts` reused `branchFromMessageId` for the
  edited user message, leaving two distinct entries on different branches of the same JSONL file
  carrying the same `clientMessageId`.
- **Browser-only per-Turn changed files**: `turn-files` lived exclusively in `localStorage`. Cards
  vanished on detached Turns and across devices, and Message Edit had to prune `displaced.turnFiles`
  manually on the client.
- **Overloaded Turn finalization**: `TurnCollector` mixed prompt assembly (`/skill:` expansion and
  attachment inlining) with event streaming, and `finalizeTurn` reset `finalizeStarted = false`
  inside its `catch` block — allowing a concurrent or fallback caller to append a second terminal
  event to `SessionEventLog` and poison subsequent reconnects.

This ADR records the architectural decisions implemented across `.scratch/coding-agent-message-identity/`
(tickets 01–07), anchored by upgrading `@earendil-works/pi-coding-agent` from `0.85.1` to `1.10.0`.
It amends [ADR 0015](./0015-message-edit-rewinds-coding-agent-session.md) (Message Edit identity
and `turn-files`) and builds on
[ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md) and
[ADR 0017](./0017-coding-agent-workspace-instance.md) without reopening either.

## Decision

### 1. The Pi session tree is an append-only message database with Worker-minted immutable PKs

Every Coding Agent Session treats its Pi JSONL tree as an append-only database whose `message`
entries carry an opaque, immutable primary key (`message.messageId: string`) generated **exclusively
by the Coding Agent Worker** (`crypto.randomUUID()`). No client or external caller supplies or
reuses persistent primary keys.

Three cooperating pieces enforce this inside `packages/coding-agent`:

1. **Single persistence gate (`src/session/message-identity.ts`)**: `createSessionManager()` and
   `openSessionManager()` are the sole Worker entry points for creating or opening a `SessionManager`
   (used by `SessionRegistry` and `CodingAgentWorkspace.runSubagent`). Both call
   `attachMessageIdentityGate(sessionManager)`, which wraps `sessionManager.appendMessage(message)`:
   - **Historical seeding**: on `open()`, it seeds a per-session `Set<string>` from existing
     `message` entries using `readPersistedMessageId(entry)`, tolerating legacy duplicate
     `clientMessageId`s already on disk from pre-ADR-0019 Message Edits.
   - **`NOT NULL` invariant**: if `message.messageId` is absent or empty at persistence time, the
     gate assigns `crypto.randomUUID()` (returning a shallow copy via `stampMessageId` if the
     object is frozen). Missing ids on core roles (`user`, `assistant`, `toolResult`) log
     `session.message_id_missing_at_persist` at `warn` level because normal execution stamps them
     beforehand; non-core roles (`system` persisted by Pi `1.10.0`, `bashExecution`, third-party
     extensions) are stamped silently.
   - **`UNIQUE` invariant (fail-fast)**: if `message.messageId` is already present in the session's
     `Set`, the gate logs `session.duplicate_message_id_at_persist` at `error` level and throws
     *before* calling the underlying `appendMessage`. Because the Worker is the only PK generator,
     a duplicate is always an internal defect; failing fast prevents JSONL corruption and surfaces
     cleanly as `RUN_ERROR`. The id is inserted into `knownIds` only after `appendMessage` succeeds.
2. **Per-session identity coordinator (`SessionMessageIdentity`)**: instantiated 1:1 with each gated
   `SessionManager` and resolved through a private `WeakMap` (`getSessionMessageIdentity`, zero
   process-global state). `TurnCollector.stop()` invokes `identity.resetTurn()`, clearing all
   in-flight per-Turn state (`pendingPromptUser`, `activeAssistantId`, `toolResultIds`) so failed or
   aborted Turns never leak stale ids.
3. **Unconditional first-party identity extension (`src/extensions/message-identity/index.ts`)**:
   registered as `<inline:message-identity>` **unconditionally inside `makeCreateRuntime()`**
   (`src/runtime/runtime-factory.ts`) — alongside, not inside, the five workspace-capturing
   factories in `src/workspace/extension-factories.ts` — so parent sessions, disk reloads, Subagents,
   and standalone `SessionRegistry` test harnesses all run it. Because Pi executes extension hooks
   before `session.subscribe` listeners and before `sessionManager.appendMessage()`, the hooks
   coordinate every core role cleanly:
   - **Initial Turn `user` message** (normal prompt, Message Edit, detached Turn, Subagent):
     `startTurnCollector` mints `promptUserId`, stamps it onto `userTail` in `MESSAGES_SNAPSHOT`
     (preserving client attachments/images), and registers `{ id: promptUserId, clientPromptText }`
     on `SessionMessageIdentity`. In `message_start`, the extension consumes the pending record and
     stamps `message.messageId` and `clientPromptText` in place (Pi never clones `user` objects);
     `message_end` acts as an idempotent fallback only if `messageId` is missing.
   - **Mid-Turn queued `user` message (`Pending Message` / `Steering`)**: when delivered at
     `message_start` with no pending prompt user and no existing `messageId`, the extension mints
     and stamps a fresh UUID; `TurnCollector` detects `endedId !== promptUserId` and emits
     `TEXT_MESSAGE_START/CONTENT/END` with that exact id.
   - **`assistant` message**: because Pi passes a shallow clone `{ ...partialMessage }` to
     `message_start`/`message_update` and the original `finalMessage` to `message_end`, the
     extension mints `activeAssistantId` in `message_start` (one assistant message is in flight at a
     time; each `auto_retry` attempt gets its own `message_start`/`message_end` pair and UUID) and
     in `message_end` returns `{ message: stampMessageId({ ...message }, id) }` so Pi replaces
     `finalMessage` in place before `session.subscribe` and `appendMessage`.
   - **`reasoning` (`thinking`) sub-block**: projected 1:1 from its owning assistant PK via
     `reasoningMessageId(assistantId)` (`${assistantId}-reason`). It is not a separate database row
     and needs no deduper.
   - **`toolResult` message**: in `tool_execution_end` (which Pi fires before constructing
     `ToolResultMessage`), `PiToAguiTranslator` requests `identity.getOrCreateToolResultId(rawToolCallId)`
     keyed on Pi's **real** `toolCallId` (before `toolIdMap` remapping) and emits `TOOL_CALL_RESULT`
     with that `messageId`. In `message_end`, the extension consumes `takeToolResultId(toolCallId)`
     and stamps the same id before persistence. If `message_end` arrives without a preceding
     `tool_execution_end`, the extension stamps a fresh UUID first and the translator reads it from
     `event.message`.

Upgrading `@earendil-works/pi-coding-agent` to `1.10.0` underpins this model: Pi now flushes the
JSONL on the first `user` message, rolls back memory if `_appendEntry` fails on disk, handles leaf
`navigateTree` natively (removing the manual leaf-edit workaround in `TurnRunner`, including for the
first user message of a session), returns typed `QueuedInputDisposition` on `followUp`/`steer`, and
persists `role: "system"` entries that projection ignores cleanly.

### 2. Live ↔ persisted coherence (R1) and pure single-pass projection without regeneration (R2)

- **R1 — Live equals persisted**: `PiToAguiTranslator` accepts a narrow `MessageIdentityPort` in
  `TranslatorContext` (satisfied by `SessionMessageIdentity`) and never derives ids from timestamps
  or tool call ids. At Turn close, `TurnCollector` checks a post-condition against
  `sessionManager.getBranch()`: every emitted real-row `messageId` (normalizing
  `REASONING_MESSAGE_CHUNK`'s `${assistantId}-reason` to `assistantId`, and counting `promptUserId`
  only when `MESSAGES_SNAPSHOT` was appended) must exist in the active branch with that exact id.
  Missing ids on `RUN_FINISHED` log a structured `error` (`session.turn_message_identity_mismatch`)
  without mutating the JSONL; on `RUN_ERROR` or abort, missing ids degrade to `warn` because Pi
  intentionally does not persist incomplete streams before `message_end`.
- **R2 — Pure read with zero regeneration**: `BranchTranscriptProjector`
  (`src/agui/branch-transcript-projector.ts`) is the single owner of `sessionManager.getBranch()`
  reads (which Pi returns in **root → leaf** order). `projectBranchTranscript(session)` walks the
  active branch once to produce AG-UI `messages`, `userEntriesById`, and persisted `turnFiles`;
  `findUserEntryById()`, `countBranchMessages()`, and `findSubagentSessionIdInBranch()` live in the
  same module. Every persisted `message` entry resolves its id strictly through:

  ```ts
  readPersistedMessageId(entry) // entry.message.messageId ?? entry.message.clientMessageId ?? entry.id
  ```

  Historical JSONL files written before ADR 0019 therefore keep stable, already-persisted ids
  (`clientMessageId` or Pi's persisted `entry.id`) with zero timestamp hashing and zero `IdDeduper`.
  Legacy modules and dead surfaces (`agui-messages.ts`, `message-edit-target.ts`, `IdDeduper`,
  `userMessageId`, `assistantMessageId`, `toolResultMessageId`, `hydrateState`, `UnknownAguiEvent`)
  are deleted; `AguiEvent` is strictly `KnownAguiEvent`, and `src/agui/message-ids.ts` retains only
  `reasoningMessageId`.

### 3. Client-local optimistic reconciliation without extending the send protocol

Centralizing PK generation in the Worker means **zero protocol changes for message identity**:
`sendPrompt`, `followUp`, `steer`, and `PendingQueues` carry no client-generated message ids.

The only message rendered optimistically in `agent.messages` before the Worker responds is the user
message just submitted in `use-coding-agent.ts` (~20–50 ms until `RUN_STARTED`):

- Both normal sends and Message Edits insert a client-local ephemeral id
  (`optimistic-${crypto.randomUUID()}`) and record it in `pendingOptimisticIdRef`. Message Edit
  never reuses `branchFromMessageId`.
- Immediately after `RUN_STARTED`, the Worker emits `MESSAGES_SNAPSHOT` carrying the minted
  `promptUserId`, replacing `agent.messages`.
- Because `UserMessage` wraps its bubble in an entry animation (`<motion.div>`), swapping the React
  `key` from `optimistic-...` to the Worker UUID would remount the bubble and replay the animation.
  `use-coding-agent.ts` therefore keeps a session-scoped `renderKeyByMessageId` map: when
  `MESSAGES_SNAPSHOT` arrives with a trailing `user` message while `pendingOptimisticIdRef` is set,
  it binds `persistedId → optimisticId` and clears `pendingOptimisticIdRef` (which is also cleared
  on `onRunFailed`, `sendMessage` failure, `loadSnapshot()`, and `sessionId` changes).
- `renderKeyByMessageId` is passed to `AgentConversation` solely to stabilize the React `key` of
  user blocks; `AgentMessage`'s memo comparison still compares `message.id`, so `onEdit` immediately
  updates to the persisted Worker PK without remounting `UserMessage`.

### 4. Per-Turn changed files (`turn-files`) live in the Pi session and `SessionSnapshot`, not `localStorage`

Per-Turn changed files move from browser `localStorage` into the Pi session tree itself:

- **Renderable assistant anchor**: `TurnCollector` tracks the last *renderable* `assistant` message
  produced in the **current Turn** (non-empty trimmed text, non-empty trimmed thinking, or at least
  one tool call). It never anchors to an earlier Turn's assistant or to an empty error/aborted
  assistant message; if a Turn produces no renderable assistant, `turn-files` are neither persisted
  nor emitted.
- **Deferred finalization and true one-way latch**: `TurnCollector` holds `pendingTerminalEvent`
  until `runtime.session.prompt()` settles. In Pi `1.10.0`, `_handlePostAgentRun()` runs after
  `agent_end` and may trigger overflow-compaction recovery (`agent_end` arrives with
  `willRetry: false`, followed by auto-compaction and `agent.continue()`). Waiting for `prompt()` to
  settle prevents closing the Turn prematurely or racing `appendCustomEntry("turn_files", ...)`
  against auto-compaction. `createTurnFinalizer` enforces an irreversible one-way latch
  (`finalizeStarted` is never reset on error), so a failure in git diffing or persistence logs
  `session.turn_files_failed`, still appends the single terminal event, and never allows a double
  terminal in `SessionEventLog`.
- **Persistence and wire contract**: when a Turn has changed files and a valid anchor,
  `createTurnFinalizer` persists `sessionManager.appendCustomEntry("turn_files", { runId, assistantMessageId, files })`
  on the active branch and emits `FILES_CHANGED_EVENT` carrying the same `assistantMessageId`
  (optional on the wire for mixed-version rollout compatibility, with fallback to the last assistant
  message on older workers).
- **Snapshot hydration and automatic Message Edit pruning**: `BranchTranscriptProjector` projects
  active-branch `custom("turn_files")` entries into `SessionSnapshot.turnFiles`
  (`Record<string, TurnChangedFile[]>`, plain JSON object, optional for rollout compatibility). The
  Coding Agent UI hydrates `turnFiles` in both SSR bootstrap and `loadSnapshot()`, prunes in-memory
  `turnFiles` against surviving message ids on `MESSAGES_SNAPSHOT`, and removes all `localStorage`
  persistence (`loadTurnFiles`, `persistTurnFiles`, `displaced.turnFiles`). Because `navigateTree`
  takes abandoned entries off `getBranch()`, Message Edit drops abandoned `turn-files` automatically
  on the session side.
- **Pure `PromptAssembler`**: `/skill:` expansion and attachment inlining are extracted out of
  `TurnCollector` into `src/session/prompt-assembler.ts` (`expandLeadingSkillCommands`,
  `prepareClientPrompt`, `PromptAssembler`) with an injectable `readSkillFile` reader so prompt
  assembly can be tested without touching the filesystem.

## Considered Options

- **Keep timestamp / `toolCallId` derivation with a seeded `IdDeduper`**: leaves multiple
  implementations that must agree across live streaming, reloads, retries, and Message Edit; already
  diverged on queued user messages, `auto_retry`, and remapped tool call ids.
- **Use Pi's `SessionEntry.id` as the streaming `messageId`**: `appendMessage` generates `entry.id`
  only at `message_end` and accepts no external id (including in Pi `1.10.0`), which is too late for
  `message_start` streaming and optimistic UI rendering.
- **Correlate ids via `WeakMap<PiMessage, string>` from `PiToAguiTranslator` to `message_end`**:
  broken against Pi's runtime semantics — `message_start` for assistants receives a shallow clone
  (`{ ...partialMessage } !== finalMessage`), `tool_execution_end` fires before `ToolResultMessage`
  is created, and extension hooks run *before* `session.subscribe`.
- **Persist ids in separate `custom` entries (before or after each message) or via
  `appendLabelChange`**: extra nodes before messages alter `parentId` topology (affecting
  `navigateTree`, `firstKeptEntryId`, and Compaction); nodes after messages lose crash atomicity;
  labels carry Pi UI semantics. Storing `message.messageId` inside `entry.message` is atomic with
  the append, survives Compaction and `navigateTree`, and is ignored by Pi's LLM adapters.
- **Mint persistent PKs on the client (`userMessageId` on `sendPrompt`, `PendingMessage { id, text }`
  on `followUp`/`steer`) or transmit a `clientId` for optimistic reconciliation**: spreads PK
  ownership across five origins, expands RPC/queue protocols, and requires sweeping stale queued
  ids, even though queued messages are not rendered in `agent.messages` and client-local
  `renderKeyByMessageId` already keeps the optimistic user bubble's React key stable.
- **Reuse `branchFromMessageId` on Message Edit**: violates session-wide PK uniqueness by giving two
  distinct entries on the abandoned and active branches the same id.
- **Keep `turn-files` in browser `localStorage`**: cannot survive detached Turns or cross-device
  reloads and forces manual client-side pruning on Message Edit.

## Consequences

- **Single owner for writes and reads**: the Worker is the sole minter of persistent message PKs,
  and `BranchTranscriptProjector` is the sole reader of `getBranch()`. Live streaming, reconnects,
  reloads, Subagents, `auto_retry`, Compaction, and Message Edit all observe the exact same
  `messageId`.
- **Legacy sessions remain readable without migration**: pre-ADR-0019 JSONL transcripts resolve
  stably through `clientMessageId ?? entry.id`, and `openSessionManager()` tolerates historical
  duplicate `clientMessageId`s already on disk.
- **Accepted consequence for historical `turn-files`**: deleting `localStorage` persistence means
  Turns completed *before* this rollout (whose JSONL files contain no `custom("turn_files")` entries)
  no longer show their changed-files card after reload. All new Turns — including detached Turns and
  cross-device reloads — persist `turn-files` on the active branch, survive Compaction, and drop
  cleanly when Message Edit creates an Abandoned Branch.
- **Stricter event and finalizer invariants**: `AguiEvent` is exhaustively typed without an
  `UnknownAguiEvent` escape hatch, `createTurnFinalizer` prevents double terminals in
  `SessionEventLog`, and `PromptAssembler` is pure and unit-testable without disk I/O.
- **Client state anchored to message ids stays intact**: Message Edit, Response Comments, and
  `turn-files` continue to anchor to message ids with no data-model rewrite, now backed by immutable
  primary keys.

## Related

- [ADR 0015](./0015-message-edit-rewinds-coding-agent-session.md) — Message Edit; amended with a
  note recording fresh PKs on edit, `BranchTranscriptProjector` lookup, and session-persisted
  `turn-files`.
- [ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md) — Bridge↔Worker wire
  contract (`SessionSnapshot.turnFiles` and `FILES_CHANGED_EVENT.value.assistantMessageId`; zero
  protocol changes for message identity).
- [ADR 0017](./0017-coding-agent-workspace-instance.md) — `CodingAgentWorkspace` boot-time state and
  extension factories; `<inline:message-identity>` complements them via unconditional registration
  in `makeCreateRuntime()`.
