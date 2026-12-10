---
status: accepted
date: 2026-12-04
---

# The Coding Agent Bridge owns session access and the server-resolved session bootstrap

## Context

The server-side half of the Coding Agent Client had no module of its own. What should have
been one decision — who may reach which Coding Agent Session, and what is needed to open one —
was spread across 21 Next.js route modules, `actions.ts` and `session-bootstrap.ts`:

- Every route consulted the session store on its own, so each one re-implemented the
  ownership check. `/snapshot`, `/connect` and `getSubagentSessionAction` additionally
  forwarded a client-supplied `parentSessionId` and `project` without verifying that the
  caller owned the parent session; the worker only verified the child↔parent relation, so a
  Subagent could be reached by anyone who could name it.
- Session-opening data (model, thinking level, skills, prompts) was fetched by four separate
  client hooks against four GET metadata routes, with no shared implementation between the
  routes and the session page's server render. `modelId: null` meant both "the server could
  not ask" and "asked, and the answer is empty", so the client re-asked `/model` even for
  an empty answer, and a cold session raced `/skills` and `/prompts` in two requests.

The consolidation effort that fixes this is
`.scratch/coding-agent-bridge-consolidation/` (tickets 01–04, merged on this branch). This
ADR records the direction so a future review does not re-propose the split. It rests on
[ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md) (the Bridge↔Worker
seam: `coding-agent/protocol` owns the wire, `WorkerClient` the client) and
[ADR 0017](./0017-coding-agent-workspace-instance.md) (the worker's state belongs to one
boot-time `CodingAgentWorkspace`), and it does not reopen either.

## Decision

### 1. The Bridge is the single ownership guardian of Coding Agent Sessions

`packages/chatbot/lib/features/code/bridge/` (server-only) is the one server-side door to the
Coding Agent Worker. One function, `authorizeCodingAgentSession`, resolves every access
request into exactly three outcomes:

- **`owner`** — the session has a DB row and the caller owns it; the row's `project` travels
  with the verdict so callers never query the store a second time;
- **`subagent`** — the session has no DB row (Subagent sub-sessions never get one) and the
  `parentSessionId` the caller presented belongs to the caller; the **parent's row decides
  the project**, and a client-supplied project is never trusted;
- **`not-found`** — anything else fails closed.

Routes and server actions stop consulting the session store on their own. A Subagent is
always authorized through its parent session, never as an independent resource, which places
the parent-ownership check in exactly one place. The worker's own child↔parent guard
(`assertSessionAccess`) remains in force as a second, independent layer (ADR 0016's typed
`InvalidParamsError`).

The Bridge's module surface follows the same one-reader rule: one reader per datum (model
with catalog reconciliation, thinking level, skills, prompts, snapshot), shared by the server
render and the recovery route — never one implementation per caller.

### 2. Session-opening data is resolved on the server; the client re-asks only the unresolved

The session bootstrap is **tri-state**. Each datum of the opening profile (snapshot, model,
thinking level, skills, prompts) distinguishes:

- **unresolved** — the server could not ask (worker unreachable, RPC failed): the client
  re-asks through the capabilities recovery route;
- **resolved-empty** — the server asked and the answer is empty (e.g. a session that never
  ran has no thinking level): an answer, so the client keeps its default and does not
  re-ask.

The client never re-asks for what the server already answered. The four GET metadata routes
are replaced by **one** capabilities route that returns the same profile the server render
builds, using the same Bridge readers — one request, one worker-side initialization for a
cold session. This route is the degradation path for the tri-state contract; it is not part
of the reconnect reattach path, which keeps its own `/connect` + `/snapshot` contract
untouched.

### 3. Repository access stays out of scope (decision D1)

The guardian covers Coding Agent Sessions and their Subagents only. File Browser, Artifact
and changes routes do not go through it: there is no user↔Repository relation in the schema,
and the operator decided (D1, 2026-11-20) not to restrict registration or introduce
per-user Repository access in this effort. A future decision may revisit this; it is
recorded here so the absence of a guard on those routes is read as a scoped, decided gap,
not an oversight.

## Considered Options

- **Keep the per-route ownership checks.** Smallest change, but every new route re-implements
  the check, the Subagent parent-ownership hole stays open, and a review cannot point at one
  place that decides access.
- **Authorize Subagents as first-class rows.** Would let Subagents be owned directly, but
  Subagent sub-sessions deliberately have no DB row (spec §4.4); giving them one duplicates
  state the parent already carries.
- **Push the ownership check into the worker.** The worker has no user identity and no DB;
  the Chatbot is where users live. The worker keeps only its child↔parent integrity guard.
- **Keep the four client metadata hooks and make the bootstrap ambiguous-free in place.**
  Preserves the hooks but keeps four routes and four readers; the one-reader rule and the
  single capabilities route are cheaper and remove the `/skills` + `/prompts` race.

## Consequences

- **One place answers "who may reach this session".** New routes inherit the guardian
  instead of copying a check; the Subagent parent-ownership hole is closed structurally,
  not by patching individual routes.
- **The client asks at most once more.** A degraded bootstrap costs one capabilities request
  for the unresolved fields only; resolved-empty fields never trigger a re-ask, and a cold
  session initializes once instead of racing two metadata requests.
- **The reconnect seam is untouched.** `/connect` and `/snapshot` keep their status codes,
  SSE framing and cancellation semantics (spec's protected zone); the capabilities route is
  additive, not part of reattach.
- **Repository-facing routes remain unguarded by this decision (D1).** Documented gap,
  deliberate.
- **Future opening data extends the profile, not the route list.** A new session datum adds
  one Bridge reader, one profile field and its tri-state meaning — not a fourth hook and a
  fifth route.

## Related

- [ADR 0016](./0016-bridge-worker-seam-ownership-and-error-framing.md) — the Bridge↔Worker
  seam this module calls through; its typed errors and statuses are what the Bridge's
  degradation distinguishes.
- [ADR 0017](./0017-coding-agent-workspace-instance.md) — the worker-side instance whose
  session registry the Bridge's initialization requests reach (and whose single-flight
  resolve makes concurrent cold-session opens safe).
