---
status: accepted
date: 2026-12-28
---

# Coding Agent UI projects transcripts in one pass, keeps File Browser navigation in the URL, and renders commentable Markdown through one controlled module

## Context

This ADR closes the architecture review chain started by the Coding Agent Client review. The first
five candidates already landed as [ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md)
(Bridge↔Worker seam), [ADR 0017](./0017-coding-agent-workspace-instance.md) (Worker workspace and
in-process extensions), [ADR 0018](./0018-coding-agent-bridge-session-ownership-and-bootstrap.md)
(Bridge session ownership and bootstrap), [ADR 0019](./0019-coding-agent-message-identity-and-session-turn-files.md)
(Worker branch projection and message identity) and [ADR 0020](./0020-headless-coding-agent-session-store-and-shared-composer.md)
(headless session store and shared composer). This ADR records candidate 2, the last remaining
item; it does not reopen any earlier ADR, and the Worker-side `BranchTranscriptProjector` from ADR
0019 is untouched.

Three structural defects reinforced each other across the Coding Agent UI:

- **Duplicated navigation state coupled to comment drafts.** `FileBrowserProvider` held `scope`,
  `pathStack`, `activeFile` and session `pendingComments` in memory. Navigation actions only
  mutated memory and a `DeepLinkSync` effect reconciled the URL afterwards, so the address bar did
  not reflect internal navigation, links needed a manual `preventDefault` + store mutation, and
  hydrating comments in `useEffect` opened an empty window on every remount.
- **Two commentable Markdown implementations.** `MarkdownPreview` segmented with `marked.lexer`
  and mounted one `<Response>` per block; `CommentableAgentResponse` segmented with Streamdown's
  `parseMarkdownIntoBlocks` and decorated Streamdown's DOM with a `MutationObserver` to anchor code
  lines. Blanket anchors, comment markers and `CommentComposer` portals diverged between them.
- **Multi-pass transcript projection and composer-driven re-renders.** `useCodingAgent` exposed
  `items: AgentItem[]`; `AgentConversation` projected again into `ConversationBlock[]`, walked it
  for files and response comments, and dimmed blocks by index while `AgentCodeChat` counted Message
  Edit discards on `items` (which included reasoning and empty assistant entries), so the banner
  count and the dimmed blocks disagreed. The draft `input` lived beside the transcript, minting a
  new `onEditUserMessage` on every keystroke and breaking `AgentMessage`'s memoization.

## Decision

### 1. `TranscriptProjector` is a pure single-pass presentation projection

`packages/chatbot/lib/features/code/transcript-projector.ts` owns the whole client presentation
projection with no React or DOM dependency:

- `projectTranscript(args)` walks `messages` once and returns an immutable `TranscriptProjection`:
  `blocks` (a discriminated union of `user`, `cycle` and `response` blocks, aligned with what the
  UI paints) and `turnFilesByBlockId` (resolved in the same pass, including reasoning-only anchors
  via `assistantOriginId`). Tool pairing (`describeToolCall`, `toolErrors`, `toolTimings`, orphan
  drops), ReAct Cycles and response-comment eligibility all resolve there.
- `useCodingAgent` exposes `projection: TranscriptProjection` instead of `items: AgentItem[]`
  (amending the thin-adapter description in ADR 0020), memoized over the session snapshot inputs
  with `enableResponseComments: !isReadonly`; read-only Subagent views therefore never receive a
  `commentTarget` and never enable Response Comments. `findOrphanedResponseComment` consumes
  `TranscriptProjection`, and `useAgentConversationScroll` depends only on `blockCount`.
- `selectAbandonedBranch(projection, editingMessageId)` is the single selector for Message Edit.
  Both the `edit-message-banner` count in `AgentCodeChatComposer` and the dimmed suffix
  `data-abandoned` in `AgentConversation` use it: every block after the edited user block is
  dimmed (cycles included), while `discardedMessageCount` counts visible `user` + `response`
  blocks so the banner keeps meaning messages.

### 2. The URL is the sole source of truth for File Browser navigation

`/agent/code/[project]/[sessionId]/files` represents its entire view as
`?scope=<uncommitted|tree>&dir=<path>&file=<path>`:

- Pure helpers in `lib/features/code/file-browser/file-links.ts` parse and validate the URL
  (`parseFileBrowserLocation`, sharing `isSafeRelativePath`), build canonical URLs
  (`fileBrowserLocationHref`, `fileViewHref`, `diffViewHref`, `dirViewHref`) and derive
  `breadcrumbsForLocation` from the effective directory. Canonical rules: `scope` defaults to
  `uncommitted`; `dir` is ignored in `uncommitted`; in `tree` an open `file` always determines the
  effective directory (`dirname(file)`) and the builder omits `dir`; invalid or traversal paths
  degrade to the root listing of their scope.
- `FileBrowserPage` (SSR) and `FileBrowserView` (client `useSearchParams`) use the same parser, so
  Back/Forward, reload of a deep link and same-route query changes all render the URL's location.
  Navigation controls are `<Link>` elements or `router.push`; `router.replace` is used only to
  canonicalize an invalid URL without adding history. `FileBrowserProvider`, `useFileBrowser`,
  `useFileBrowserIds`, `applyLocation` and `DeepLinkSync` are removed; `Note Link` and `file:`
  links are plain links without custom click handling.
- **Pending comment drafts are decoupled from navigation** in a session-scoped
  `PendingCommentsStore` (`lib/features/code/pending-comments-store/`): it reads `localStorage`
  synchronously on client construction under `coding-agent:comments:<sessionId>`, exposes an
  immutable snapshot with precomputed indexes (`byMessageId`, `byFile`, `byFileAndStartLine`,
  `countByFile`) that reuse references when unchanged, and subscribes through
  `useSyncExternalStore` (`getServerSnapshot` is a constant empty snapshot, preventing hydration
  mismatches). `PendingCommentsProvider` is mounted only in the chat layout and `/files`, never in
  `SubagentSessionView`. Navigation never recreates or rehydrates the store.
- A static `CodingAgentSessionIdsProvider` (`project`, `sessionId`) replaces the old provider's ID
  role for anchors, `ToolCallDetail`, `TurnFilesChanged` and File Browser views. It is mounted in
  the chat layout, `/files` and `SubagentSessionView`, where `sessionId` is `subSessionId` (the
  conversation shown), not the parent `sessionId` in the route params.

### 3. `CommentableMarkdown` is one controlled presentational module

`components/code/commentable-markdown.tsx` replaces the commentable parts of `MarkdownPreview`
and the whole `commentable-agent-response.tsx`. It is agnostic of pending comments and does not
mount `CommentComposer` or portals:

- **One parser and one `<Response>`**: blocks come from Streamdown's `parseMarkdownIntoBlocks`,
  wrapped by pure `lib/features/code/markdown-comment-blocks.ts` helpers (`parseMarkdownBlocks`,
  `classifyBlock`, `isHeadingSource`, `codeRange`) that compute line offsets in one pass.
  `marked.lexer` and duplicate segmentation are removed.
- **Code blocks as JSX lines**: top-level non-Mermaid fences render explicit React lines with real
  source line numbers, a lightweight header with language and Copy, and an optional numeric gutter
  (`showCodeLineNumbers`: `true` in File Browser preview, `false` in chat responses). There is zero
  `MutationObserver` and no DOM querying or index matching.
- **Memo-safe dynamic state**: `<Response>` is memoized by `children` identity, so everything that
  varies with the same content (`commentedStartLines`, `selectedLine`, `onSelectRange`,
  `showCodeLineNumbers`, Shiki tokens) travels through a memoized React Context up to the block
  component.
- **Unified anchors**: a selection is a 1-indexed inclusive `{ startLine, endLine }` range. Code
  lines anchor one line; list items and table rows anchor their mdast source line; block markers
  and non-code double-clicks anchor the block's full range. Legacy single-line comments
  (`start=end`) remain compatible, and surfaces preserve `existing.id` when editing them so
  `upsert` replaces instead of duplicating.
- **`CommentComposer` belongs to each surface**: `CodeViewFrame` owns one instance for Raw/Diff and
  Preview, and `AgentResponse` owns one for the final assistant response of a completed Turn,
  translating save/remove into `PendingCommentsStore`.
- **Composer draft isolation**: `AgentCodeChatComposer` holds the volatile draft state (`input`,
  attachments, skills, prompt refiner, parked edit draft) below `AgentCodeChat`, keeping
  `onEditUserMessage` referentially stable so typing no longer re-renders `AgentConversation`,
  `AgentMessage`, `ReActCycleView` or `TurnFilesChanged`.

## Considered Options

- **Keep `FileBrowserProvider` and `DeepLinkSync`.** Rejected: it duplicates navigation state,
  requires an effect to reconcile URL changes, forces custom link click handlers, and couples
  comment drafts to every navigation step.
- **Keep pending comments in the navigation provider or hydrate them in `useEffect`.** Rejected:
  recreating the store on navigation drops comments back to an empty list (flicker and orphan
  detection races), and an effect-based hydration reopens the same window for no benefit.
- **Keep `items: AgentItem[]` alongside `projection`.** Rejected: two parallel representations
  perpetuate divergent Message Edit counts and keep `AgentItem` as an accidental public contract.
- **Resolve `{ project, sessionId }` with `useParams()` directly.** Rejected: on the Subagent route
  `params.sessionId` is the parent session, which would break `SubagentToolLink`, `TurnFilesChanged`
  and `file:`/Artifact links for the conversation being viewed.
- **Keep two commentable Markdown implementations or the `MutationObserver` decoration.** Rejected:
  `marked.lexer` and Streamdown segmentation disagree on block boundaries, DOM post-processing
  matches lines by index and breaks on re-render, and the two surfaces already drifted in anchor
  and margin rules. Keeping `CommentComposer` inside the renderer or keeping draft state in
  `AgentCodeChat` would preserve the portal coupling and the broken `AgentMessage` memo.
- **Move comment drafts to the server.** Rejected as out of scope: they remain browser-local
  drafts under the same storage key and format, so existing drafts survive deployment.

## Consequences

- **One coherent transcript representation.** Message Edit counting and `data-abandoned` come from
  the same `TranscriptProjection` and selector, and memoized messages stay memoized while typing in
  the composer.
- **Predictable, shareable File Browser navigation.** Every folder, file and scope change updates
  the URL and participates in native Back/Forward; canonical URLs have no redundant or
  contradictory parameters. Each navigation adds a history entry by design (`replace` only
  canonicalizes invalid URLs), and Raw/Preview toggles stay local state without polluting history.
- **Comments survive navigation without flicker.** Drafts are session-scoped and independent of
  the route; clearing or switching files never loses them. **Accepted limit:** drafts remain
  per-browser `localStorage` state, not synced across devices or tabs beyond the shared key, and
  storage failures degrade to non-persisted drafts as before.
- **Uniform commentable Markdown.** Responses and previews share one anchor model and one renderer,
  with no DOM observers or duplicate parsers. **Accepted cost:** the commentable code-line render
  is a full document render, bounded to completed Turns and static file previews; streaming
  responses still use plain `<Response>` and pay no extra cost. Legacy single-line comments
  continue to match and edit in place.
- **Chinese walls preserved.** No Worker, AG-UI protocol, Bridge route, persistence schema,
  Message Edit rewind, Pending Message/Steering or `localStorage` draft format changes; read-only
  Subagent views mount neither navigation nor comment providers.

## Related

- [ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md) — Bridge↔Worker seam, first
  candidate in the architecture review chain.
- [ADR 0017](./0017-coding-agent-workspace-instance.md) — Worker workspace instance.
- [ADR 0018](./0018-coding-agent-bridge-session-ownership-and-bootstrap.md) — Bridge session
  ownership used unchanged by the File Browser routes.
- [ADR 0019](./0019-coding-agent-message-identity-and-session-turn-files.md) — Worker
  `BranchTranscriptProjector`, message identity and persisted `turn-files`; untouched by this ADR.
- [ADR 0020](./0020-headless-coding-agent-session-store-and-shared-composer.md) — headless session
  store and shared composer; its `useCodingAgent` adapter now exposes `projection` instead of
  `items`.
- [ADR 0013](./0013-model-gateway-testing-and-social-unit-tests.md) — testing at seams with real
  providers in component suites.
