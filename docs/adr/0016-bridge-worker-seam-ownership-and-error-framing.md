---
status: accepted
date: 2026-11-20
---

# The Bridge↔Worker seam owns its protocol, its client and its error framing

## Context

The seam between the Chatbot's BFF and the Coding Agent Worker (`POST /rpc`) is the last
internal boundary in this workspace without an owner. Both halves were written in different
packages and neither could see the other:

- The worker answered **every** failure with HTTP `200` and put the error in a JSON-RPC body
  (`jsonResponse` had no `status`). A pre-stream failure of `sendPrompt` — a rejected Message
  Edit, a missing session, a model guard — therefore arrived at the Chatbot as a `200` body that
  its client handed to the SSE relay as if it were an ndjson stream: one malformed line, zero
  AG-UI events, no terminal. The Turn never started and never failed (ADR 0015 broken in
  practice).
- A cursor-epoch mismatch was thrown *inside* the response stream's `start()`. The `200` and the
  headers were already committed, so the transport destroyed the socket mid-body and the BFF
  relay reported a `RUN_ERROR`: the `409` branch in `connect/route.ts` was unreachable (ADR 0007
  broken in practice).
- With nothing but `-32603` to distinguish failures, the BFF guessed the HTTP status from the
  **English prose** of the worker's message (`/already pending|no turn is running/`,
  `/Session not found/`, `/required|non-empty|…/`). Rewording a message silently changed the
  status the user saw.
- Both packages kept hand-maintained copies of the same wire shapes (`PendingQueues`,
  `Cursor`, the JSON-RPC envelope), and the worker's own `queue.ts` mirror duplicated three
  queue-coercion helpers verbatim.
- The client half of the wire lived in the **consumer** (`packages/chatbot/lib/features/code/
  worker-client.ts`) while the server half lived in the **provider**
  (`packages/coding-agent/src/transports/http.ts`), so no PR and no suite could hold both
  halves of the contract at once.

The operator approved the framing change on 2026-11-20 (ticket 04 of
`.scratch/bridge-rpc-seam/`): validate pre-stream failures **before** the stream exists and
answer them with real HTTP statuses, deliberately breaking the implicit "the RPC stays `200`
and the error comes out of the body" contract. This ADR records that direction, the ownership
decision behind it, and what the change does **not** touch.

## Decision

### 1. The provider owns the wire: `coding-agent/protocol`, and the official client

`packages/coding-agent/src/protocol.ts`, published as the `coding-agent/protocol` subpath,
declares the whole seam once:

- the JSON-RPC envelope (`RpcRequest`, `RpcResponse`, `RpcErrorObject`);
- the payload shapes both sides exchange (`Cursor`, `PendingQueues`) and the coercion helpers
  for the queue value (`pendingQueuesOf`, `emptyPendingQueues`, `stringArrayOf`);
- the error codes (`RpcErrorCode`), the single code→status table (`rpcErrorHttpStatus`), the
  worker's typed errors (`InvalidParamsError`, `SessionNotFoundError`, `ConflictError`,
  `CursorEpochMismatchError`, `RpcError`), the server-side classifier (`rpcErrorDetails`) and
  the client-side reader for error bodies (`readRpcErrorBody`).

It is deliberately **isomorphic and dependency-free** — no `node:*`, no `config`, no `tracing` —
because the Chatbot imports it from modules that ship to the browser. The worker's `/rpc`
handler, the official client (`coding-agent/client`, moved there by ticket 02) and the Chatbot's
BFF all import the same declarations; the hand-kept mirrors are gone.

**This extends ADR 0013's official-toolkit precedent one step further:** that ADR moved the
reusable *test* mechanisms of the Model Gateway into an official package and explicitly kept the
Gateway toolkit away from being a production client (*"It will not initially provide a
production client"*). Here the provider ships a **production client** as well.

It is legitimate here, and would not have been for the Gateway, for three reasons:

1. **The dependency already exists.** `chatbot → coding-agent` is a workspace dependency with no
   alternative: the Chatbot talks to the Worker over HTTP and nothing else. A client in the
   provider package adds no new coupling, it removes one (the client was in the consumer). The
   Gateway is a standalone service that ADR 0010 keeps decoupled on purpose — independent
   Python runtime, provider credentials, systemd unit, its own deploy — and whose consumers are
   deliberately free to use any OpenAI-compatible client.
2. **The client has exactly one meaning.** A `WorkerClient` is only meaningful against the
   worker that ships it. There is no second implementation to stay compatible with, so splitting
   server and client across a package boundary buys nothing and costs the ability to evolve both
   halves in one PR.
3. **This seam was explicitly excluded from the previous owner.** ADR 0013 states that
   *"Chatbot E2E keeps the Coding Agent Worker stub; the Worker is tested separately. This does
   not verify the real chatbot-to-Worker connection, which is outside this migration."* This ADR
   supplies the ownership that ADR 0013 deferred; it does not contradict it.

The client keeps taking its base URL by injection (`new WorkerClient(config.codingAgentWorkerUrl())`
at the Chatbot's composition point): the package owns the protocol, the consumer owns its
configuration.

### 2. Pre-stream failures are answered before the stream exists, with a real HTTP status

**Contract.** Every JSON-RPC error response carries the HTTP status of its code. The status is
derived in one place — `jsonResponse` calls `rpcErrorHttpStatus(error.code)` — so a client can
never mistake an error body for a stream body again:

| Code | Meaning | HTTP |
|---|---|---|
| `-32700` | the request body is not valid JSON / not an object | `400` |
| `-32602` | invalid params (fail-fast validation) | `400` |
| `404` | session (or message) not found | `404` |
| `409` | queue conflict, turn-state conflict, stale cursor epoch | `409` |
| `-32601` | unknown method | `500` |
| `-32603` | anything unclassified | `500` |

**Mechanism.** `TurnRunner.createEventStream` resolves its setup — registry lookup, parent
access guard, event-log replay (which is where the epoch is checked) — **before** constructing
the `ReadableStream`. A setup failure is thrown typed and travels to `handleRpc`'s terminal
catch, which classifies it (`rpcErrorDetails`) and answers a JSON-RPC error with its real status.
`CursorEpochMismatchError` therefore reaches `connect/route.ts` as a `409` **before** any status
line exists, and its branch is live code again (ADR 0007's guarantee, repaired).

**Typed producers.** The messages that only reached `409`/`404`/`400` through the old regexes
now throw typed errors instead of plain `Error`s: `SessionNotFoundError` (7 sites: `sendPrompt`,
`followUp`, `clearQueue`, `steer`, the prompt/skill lookups, subagent lookups),
`InvalidParamsError` (`assertPlainQueueText`, the subagent parent guard), `ConflictError` (a turn
already running, no turn running for `followUp`/`steer`, every Message Edit refusal),
`CursorEpochMismatchError` (the event log), and `QueueConflictError` (which already carried
`409` and now extends `ConflictError`). This had to come **first**: deleting the regexes without
typing their producers would have silently turned every one of those failures into a `500`.

**The code space is deliberately mixed.** JSON-RPC 2.0 reserves negative codes and suggests
application errors live in `-32000..-32099`; this seam puts the HTTP statuses `404` and `409` in
`error.code` instead. That deviation predates the protocol module (`QueueConflictError` has always
sent `409`, and clients branch on that number), and it is the invariant worth keeping: an
application code and the status the client must answer with can never disagree.
`QUEUE_CONFLICT` and `CURSOR_EPOCH_MISMATCH` share `409` for the same reason — both demand the
same client action; the method and the verbatim message already distinguish them.

**The client side.** `WorkerClient` now reads the JSON-RPC body of a non-2xx answer and rethrows
it as a `WorkerRpcError` (code + message intact), for the non-stream methods and for
`connectToSession`. Without that, a `404` would have surfaced as
`Worker request failed: 404 Not Found` and the worker's own message would have been lost. The
`sendPrompt` half of that work belongs to ticket 03, which owns the JSON-error detection for the
stream path.

**Deployment.** The worker and the Chatbot change the same contract, so they ship together in the
same `pnpm preview` cycle: a ~1–2 minute downtime window, approved by the operator as a
Production guardrail action. A worker answering `409` to a Chatbot that only understands `200`
bodies is not a supported intermediate state.

### 3. What the framing change does **not** touch

These are deliberate non-goals, recorded because each one is a boundary a future change will
want to cross:

- **Framing after the stream starts is unchanged.** Once `handleRpc` has returned a stream, the
  response is ndjson of logged AG-UI events with the existing terminal-close policy; an event-level
  failure is still an in-band `RUN_ERROR`. The change is scoped to failures that happen *before*
  the response exists.
- **The unknown-model guard stays in-band.** `session.model_not_in_registry` does not throw: it
  appends a `RUN_ERROR` AG-UI event and returns a working stream, so the user sees the failure in
  the transcript, attached to the run that caused it. Turning it into a pre-stream `400` would
  change the AG-UI behaviour (a non-goal of the spec), not just the framing.
- **`connectToSession` on a missing session keeps closing an empty `200` stream.** It is the one
  `SESSION_NOT_FOUND`-shaped condition typed in this PR but deliberately left alone: the Chatbot's
  reconnect path tolerates an unmaterialised or already-retired session and synthesizes its own run
  envelope, so a `404` here would be a user-visible behaviour change rather than a framing fix.
  Typing it is a separate decision with its own journey test.
- **`-32601` remains `500`.** An unknown method is a protocol mismatch or a caller bug, not a
  missing resource, and keeping it `500` preserves the status the pre-ADR seam produced.
- **Unclassified failures remain `500`** with `-32603` (artifacts, prompt parsing, unknown prompt
  names, project-name validation). Only the producers this seam must distinguish are typed.
- **No RPC method changes.** The wire, the 18 methods and the AG-UI vocabulary are untouched.

### 4. Scenario ownership: conformance is the provider's, journeys are the consumer's

ADR 0013 established *"Official testing tools, consumer-owned scenarios"*. This seam needs one
nuance, because here the provider also ships the client:

- **Protocol conformance scenarios belong to the provider (`coding-agent`).** What the wire looks
  like — status per code, error body shape, `id` correlation, which failures are pre-stream and
  which are in-band — can only be asserted where both halves can be held at once: the real
  `startHttpTransport` on an ephemeral port against the real `WorkerClient`, inside this package.
  A consumer asserting that would be asserting the provider's implementation, not its own
  behaviour, and could never be run by the provider. The scenarios are declared once as data
  (`createWorkerScenario`, `WORKER_SCENARIOS`) and published as the `coding-agent/testing`
  subpath, which renders them as MSW handlers for the consumer and (ticket 07) as a standalone
  server; the conformance suite realizes each fixture by putting the real worker in the state
  that produces it.
- **Consumer journeys belong to the Chatbot.** What a `409` means for the user (reset the cursor,
  show the banner, keep the draft) is chatbot behaviour, asserted in the Chatbot's own suite
  against its own HTTP seam (MSW at the BFF's `fetch`, the real client and relay) and in its E2E
  journeys against the provider's standalone scenario server.

The part of ADR 0013 that still governs both: scenario catalogs stay local to the consumer that
registers them, with no global mutable response queue, execution counter or cross-test reset. A
shared scenario *format* is not a shared scenario *registry*.

## Considered Options

- **Keep the blanket `200` and detect the error body in the client only.** Smallest change, but it
  leaves the transport unable to distinguish success from failure, keeps the socket-destroy path
  for the epoch mismatch, and forces every future consumer to re-implement body sniffing.
- **Frame post-start failures as an error envelope inside the stream.** Would allow a status-less
  error after `RUN_STARTED`, but changes the AG-UI contract (a spec non-goal), and every consumer
  would need a new parse branch for a condition that is a validation failure and can be known
  before the first byte.
- **A separate `coding-agent-client` package.** Matches the Gateway's independence but adds a
  package boundary the workspace dependency does not justify, and separates the two halves of one
  contract exactly as the current arrangement did.
- **Keep mapping statuses from message text (or a numeric `code` string table in the BFF).**
  Rejected: prose is not a contract, and a shared numeric table is what `protocol` now provides.
- **Reuse the reserved `-32000..-32099` application range.** Conforming, but it would have to
  change the `409` already on the wire since before this ADR and would hide the client action each
  code demands behind an indirection.

## Consequences

- **A rejected Message Edit is now a real failure** — `409`/`400`/`404` with the worker's message —
  instead of a Turn that never starts. Making it visible in the composer is the BFF's mapping
  (ticket 03, ADR 0015); this ADR only guarantees the status and the body.
- **`connect/route.ts`'s `409` branch is reachable** and keys on `RpcErrorCode.CURSOR_EPOCH_MISMATCH`,
  not on prose (ADR 0007). A worker restart during a reconnect now resets the client's cursor
  instead of ending the SSE stream with a `RUN_ERROR`.
- **`queue.ts` maps by code only** (`rpcErrorHttpStatus`); the five regexes are gone, and the
  worker's message still travels verbatim in the body.
- **Both halves evolve in one PR.** A protocol change is a change to `src/protocol.ts` plus its two
  consumers, compiled together.
- **A typed error is now the cheapest correct change.** Adding a failure mode means throwing one of
  the protocol's error classes; adding a code means one line in the table (and the table is the
  single source of truth for both the worker's status and the BFF's mapping).
- **Short-lived compatibility window during the rollout**: a Chatbot deployed against an older
  worker (or the reverse) sees the old framing, so the two ship together in the approved window.
- **The in-app worker stub now diverges more** (it answers `200` for unknown methods and knows no
  error paths); it is replaced by the provider's standalone scenario server in ticket 07.
- **`coding-agent/protocol` joins the package's public surface** with `./client`, and both are in
  scope of the export collapse of ticket 08. The test-only `coding-agent/testing` entry ships with
  them and is the only place the scenario catalogue lives.

## Related

- [ADR 0007](./0007-steering-mid-turn-followup-chip.md) — steering/chip guarantees; the epoch
  mismatch path this ADR repairs.
- [ADR 0010](./0010-model-gateway-desacoplado.md) — the decoupled Gateway whose "no production
  client" boundary this decision deliberately does not cross.
- [ADR 0011](./0011-configuracion-tipada-por-entorno-y-seleccion-por-argv.md) — the injected base
  URL comes from the Environment configuration.
- [ADR 0013](./0013-model-gateway-testing-and-social-unit-tests.md) — official toolkit,
  consumer-owned scenarios; this ADR extends the toolkit precedent to a production client and
  narrows the scenario rule for protocol conformance.
- [ADR 0015](./0015-message-edit-rewinds-coding-agent-session.md) — Message Edit; its refusals now
  travel as typed pre-stream errors.
