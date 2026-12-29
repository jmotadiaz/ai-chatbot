---
status: accepted
date: 2026-12-24
---

# Coding Agent session state lives in a headless store behind a thin React adapter

> **Update note ([ADR 0021](./0021-coding-agent-transcript-projection-url-file-browser-and-commentable-markdown.md)):**
> `useCodingAgent` now exposes `projection: TranscriptProjection` instead of `items: AgentItem[]`.

## Context

The client half of the Coding Agent Session had two shallow modules where it needed two deep
ones. Session state (AG-UI stream, reconnect cursor, reconnection, pending queues, optimistic
Message Edit reconciliation) was trapped in closures inside `useCodingAgent`: the store-shaped
`subscribe`/`getSnapshot`/`getServerSnapshot` functions, the four control refs and the lifecycle
`useEffect` all lived in one 1,294-line hook, and the commands read React state instead of the
live value. In parallel, the composer shell (textarea, Skill chips, Skills/Prompts picker,
Prompty modal, Prompt Refiner controls, attachments) was wired inline in `AgentCodeChat` and
cloned in `MarkdownToSessionModal`.

Two smaller edges came from the same shape: `SubagentSessionView` satisfied the interactive
result type by passing a fictitious `modelId: ""`, and `SubagentToolLink` resolved
`toolCallId → subSessionId` through the `"use server"` module `actions.ts`. Importing that
server-action module from a client component contaminated the `AgentConversation` module graph
and forced component test suites to mock the whole module.

This ADR records the decisions implemented across `.scratch/coding-agent-session-store/`
(tickets 01–04). It builds on [ADR 0007](./0007-steering-mid-turn-followup-chip.md) (Pending
Message and Steering), [ADR 0013](./0013-model-gateway-testing-and-social-unit-tests.md) (testing
at HTTP seams), [ADR 0015](./0015-message-edit-rewinds-coding-agent-session.md) (Message Edit),
[ADR 0018](./0018-coding-agent-bridge-session-ownership-and-bootstrap.md) (Bridge ownership) and
[ADR 0019](./0019-coding-agent-message-identity-and-session-turn-files.md) (message identity and
persisted `turn-files`), without reopening any of them.

## Decision

### 1. The Coding Agent Session lives in a framework-free store behind a thin React adapter

Session state moves into `packages/chatbot/lib/features/code/coding-agent-session-store/`, built
by `createCodingAgentSessionStore(args, deps?)`. Its public surface is narrow: `subscribe`,
`getSnapshot`, `getServerSnapshot`, `start() → stop()`, `setTurnConfig` and the five commands
(`sendMessage`, `enqueueFollowUp`, `clearQueue`, `promoteToSteering`, `cancel`). It follows the
same general pattern as `createFileBrowserStore`/`useFileBrowser`: a framework-free store with
`subscribe`/`getSnapshot` consumed by React through `useSyncExternalStore`.

The store separates two kinds of state:

- **`PublicSnapshot`** is immutable and exposed to React (with SSR seeding and a defensive copy of
  messages), coalesced with rAF batching; it carries messages, run status, tool errors/timings,
  `turnFiles`, pending queues and render-key bindings.
- **`ControlState`** never enters a React snapshot: reconnect cursor, retained terminal cursor,
  `shouldReconnect` and the pending optimistic message id. `TurnConfig` (`modelId`,
  `thinkingLevel`) is live state seeded from the args and updated via `setTurnConfig`, so the
  first render and synchronous tests never see an empty model window.

Internally the store is decomposed without exporting extra public modules: a **pure event
reducer** (`agent-event-reducer.ts`) maps `(event, snapshot, control)` to snapshot/control
patches, a **lifecycle controller** (`session-lifecycle.ts`) owns connect retries/backoff,
snapshot recovery, the page listeners and the agent subscription, and the commands read the
store's live state instead of React closures. Only events that change `PublicSnapshot` notify
subscribers; a control-only event (a cursor advance) produces zero re-renders. `start()` returns
an idempotent `stop()` and is reentrant (`start → stop → start` on the same instance survives
React StrictMode); the lifecycle never opens a subscription during SSR. Platform seams
(transport, `fetch`, page listeners, rAF) have production defaults and can be injected, making
the store and reducer testable in node without React or jsdom.

`useCodingAgent` remains a thin adapter: `useSyncExternalStore`, `useEffect` over
`start() → stop()`, `setTurnConfig` when props change and memoized `groupItems`. The interactive
interface (`UseCodingAgentResult`) is unchanged. Read-only sessions use a discriminated args
variant (`{ mode: "readonly" }`, no `modelId`): commands are inert in the store and omitted from
the hook's return type through TypeScript overloads (`ReadonlyCodingAgentResult`), so
`SubagentSessionView` observes stream and snapshot without faking a model or being able to call a
mutating command.

### 2. The composer is one controlled module; session logic stays in the parent

`CodingAgentComposer` is the shared prompt shell composed by `AgentCodeChat` and
`MarkdownToSessionModal`. It owns the textarea and leading Skill chips, the message options
menu (attachments, Skills/Prompts, reasoning level) and its internal `PromptFormModal`, the model picker, Prompt Refiner actions and the submit control. Its props are
grouped (`draft`, `capabilities`, `refiner`, `submit`, optional `attachments`, `reasoning`,
`model`, `secondaryAction`, `header`) instead of a flat bag of twenty props, and the draft stays controlled
by the parent. The modal omits the optional slots it does not use, while `AgentCodeChat` keeps in
the parent every piece of session logic — Message Edit parked draft, Pending Message chip,
Steering promotion and pending Response Comment serialization — because those belong to the
session, not to the prompt shell. Behaviour defined in [ADR 0007](./0007-steering-mid-turn-followup-chip.md)
and [ADR 0015](./0015-message-edit-rewinds-coding-agent-session.md) is unchanged.

### 3. Subagent lookup is a parent-guarded Bridge route, not a server action

Reading `toolCallId → subSessionId` becomes
`GET /api/agent/code/sessions/[sessionId]/subagent?toolCallId=…`, where `sessionId` is the parent
session. The route authorizes that parent through the Bridge's
`authorizeCodingAgentSession` guardian (fail-closed, same as `/snapshot` and `/connect`) and then
asks the worker for `getSubagentSession` through the Bridge worker client.
`SubagentToolLink` fetches this route and `getSubagentSessionAction` is removed from
`actions.ts`. A failed or missing lookup renders nothing.

The docked sidebar follows the same rule: it reloads its session list on every page through
`GET /api/agent/code/sessions?project=…&limit=…`. Next.js runs Server Actions in the same queue as
navigations, so loading the list with one could send the user back to the page they had just left.

The route keeps session ownership in the Bridge ([ADR 0018](./0018-coding-agent-bridge-session-ownership-and-bootstrap.md))
and removes `"use server"` from the client module graph. That eliminates the need for component
test suites to mock the whole `actions.ts` module and lets `SubagentToolLink` and its ancestors be
tested at the HTTP seam with MSW, like the rest of the Coding Agent UI.

## Considered Options

- **Split the store into three public modules (stream, reconnection, command runner).**
  Rejected: the control state shared by all three (cursor, terminal cursor, reconnect flag,
  optimistic id) would have to cross three seams and reintroduce the coupling the extraction
  removes.
- **Keep the composer duplicated or wire a flat props bag.** Rejected: duplication already let
  the modal omit `isLoadingRefinedPrompt` and forces every composer change in two surfaces; a
  flat bag of slots obscures the controlled-draft contract.
- **Keep Message Edit and Pending Message state inside the composer.** Rejected: they are
  session behaviours (parked draft, mid-turn guards, queue ownership), not presentation state,
  and the modal never uses them.
- **Keep `getSubagentSessionAction` as a server action.** Rejected: importing a `"use server"`
  module from a client component pulls the server boundary into the component graph, bypasses
  the Bridge's single ownership guardian, and forces whole-module mocks in component tests.
- **Let `SubagentSessionView` keep using the interactive hook signature.** Rejected: it hides
  illegal commands at runtime and requires a fictitious model; TypeScript overloads make the
  read-only contract explicit.

## Consequences

- **No protocol or behaviour change.** `/connect` and `/snapshot` payloads, SSE framing,
  reconnect and 409 recovery remain untouched (the protected seam of the spec); the store moves
  the existing lifecycle, it does not redesign it.
- **Stale closures and unnecessary renders disappear.** Commands read live store state, and
  control-only events do not notify React; streaming notifications are coalesced per frame.
- **Session logic is unit-testable without a browser.** Pure reducer and store lifecycle run in
  node with a fake transport; the React adapter is the only React-bound part.
- **Interactive consumers are unaffected.** `UseCodingAgentResult` is the same shape; the shared
  composer already fixes the modal's missing refiner loading state and gives future prompt
  surfaces one shell. It was extracted after the Prompt Refiner prerequisites (spec D5) so the
  `usePromptRefiner` call sites were refactored once.
- **Subagent reads stay fail-closed and testable.** The parent ownership check lives in the
  Bridge guardian, and component suites exercise the lookup at the HTTP seam instead of mocking
  an entire `"use server"` module.

## Update (2026-12-28, ADR 0021)

Preserving the decision above as written, [ADR 0021](./0021-coding-agent-transcript-projection-url-file-browser-and-commentable-markdown.md)
supersedes the adapter's projection field: `useCodingAgent` (and `ReadonlyCodingAgentResult`) now
exposes `projection: TranscriptProjection` instead of `items: AgentItem[]`, computed by the pure
single-pass `projectTranscript` with `enableResponseComments: !isReadonly`. The headless session
store itself and the shared composer ownership described here are unchanged.

## Related

- [ADR 0007](./0007-steering-mid-turn-followup-chip.md) — Pending Message and Steering semantics
  kept intact and owned by the parent, not the composer.
- [ADR 0013](./0013-model-gateway-testing-and-social-unit-tests.md) — HTTP-seam testing policy
  followed by the store and the Subagent route.
- [ADR 0015](./0015-message-edit-rewinds-coding-agent-session.md) — Message Edit rewind and
  read-only Subagent view; its client wiring now lives in the session store and parent.
- [ADR 0018](./0018-coding-agent-bridge-session-ownership-and-bootstrap.md) — Bridge as the
  single ownership guardian used by the Subagent lookup route.
- [ADR 0019](./0019-coding-agent-message-identity-and-session-turn-files.md) — message identity
  bindings and persisted `turn-files` carried unchanged through `PublicSnapshot`.
