# Playwright E2E

The repository-level E2E suite: it drives the deployed chatbot in a browser
(Test Environment, `--env=test`) against the real application, a real test
PostgreSQL, the Mock Model Gateway and the worker scenario server.

Selection policy (unit tests by default; E2E only for guarantees that require
a real browser) lives in
[ADR 0013](../../../../docs/adr/0013-model-gateway-testing-and-social-unit-tests.md).
Every retained spec states, in a comment next to its `test.describe` (or its
individual case), what browser behavior it verifies and what a unit test would
omit. The historical cases were reviewed during the social-testing migration
(tickets 06, 07, 09 and 14); the consolidated inventory and the skip accounting
live in `.scratch/social-testing-migration/issues/16-verificacion-final.md`.
Everything verifiable without a real browser belongs under `tests/unit/`.

The suite has one skipped case: `chat/projects/chat.spec.ts` "3.3 'Test Chat' in
Configuration View" (`test.fixme`). Its behavior is covered socially by
`tests/unit/project/project-form.test.tsx`; whether the browser case is kept or
dropped after that replacement is an open operator decision (ticket 06, surfaced
by ticket 16). The only other skip in the repository is the conditional client
bundle contract (`tests/unit/scripts/client-bundle-no-secrets.test.ts`), which
skips itself when `.next/verify` is absent.

## Layout

```
tests/e2e/
├── global-setup.ts      # waits for :5434, starts the Mock Gateway (:4001) and the worker scenario
│                       # server (:3017), runs Drizzle migrations
├── global-teardown.ts   # closes the worker scenario server and the Mock Gateway this run started
├── fixtures.ts          # `test` with db/db-seed fixtures (user, chats, projects)
├── db-seed.ts           # the Test Environment user used to log in
├── seed.spec.ts         # representative journey: login + send a message
├── chat/                # chat, hub, resume, projects, settings, attachments
│   ├── components/      # page components (header, model picker, hub panels, sidebar, …)
│   └── pages/           # page objects (chat, hub, history, project)
└── agent-code/          # sidebar-based Coding Agent journeys
    └── session.ts       # shared prologue: open a session, submit a prompt
```

## Resources and lifecycle

| Resource | Where it comes from |
| --- | --- |
| PostgreSQL `:5434/test` | `pnpm --filter chatbot db:test:start` (docker compose), run by `test:e2e`; migrations run in `global-setup.ts` |
| Dev server `:3001` | Playwright `webServer` (`scripts/next-cli.ts dev --env=test --port=3001`; Turbopack, the launcher's default) |
| Mock Model Gateway `:4001` | `global-setup.ts` (`ensureMockGateway`, idempotent) / `global-teardown.ts` |
| Worker scenario server `:3017` | `global-setup.ts` (`ensureWorkerScenarioServer`, idempotent) / `global-teardown.ts`. It is the worker the Test Environment is configured with (`codingAgentWorkerUrl` in `packages/config/src/config.test.ts`), so it must be up before `webServer` starts |

Both servers follow the same lifecycle as the database: started once per run,
re-used if a previous run left one listening (the setup probes the port before
binding), and stopped in the teardown. Journeys run in parallel against them;
the suites share one lazily compiled dev server.

## Model scenarios

The Gateway answers come from the consumer-owned catalog and named profile in
[`tests/mocks/gateway/catalog.ts`](../mocks/gateway/catalog.ts) and
[`tests/mocks/gateway/profiles.ts`](../mocks/gateway/profiles.ts); the protocol
itself is the shared toolkit
([`packages/model-gateway/js`](../../../model-gateway/js/README.md)). The catalog
and profile are fixed for the whole run — the application caches the catalog per
process (60 s TTL), so a per-test mutation would leak into later journeys. To add
a capability id or an answer, follow "Adding a New Capability" in
[`tests/AGENTS.md`](../AGENTS.md).

## Worker scenarios

The worker is not a chatbot route: it is the provider-owned toolkit's standalone
HTTP server, `coding-agent/testing/server` (`startWorkerScenarioServer`), which
serves exactly one route, `POST /rpc`. The chatbot reaches it as a real external
origin — the same way it reaches the real worker — so the seam under test is the
real one: real HTTP statuses (a pre-stream refusal is a `409`, not a stream with
an error frame), real ndjson framing and real disconnects.

What the worker answers lives in [`tests/mocks/worker/`](../mocks/worker/), next
to the Gateway's catalog and profiles:

- [`profile.ts`](../mocks/worker/profile.ts) — `e2eWorkerResponders()`: one
  responder per RPC method, plus the fixtures the specs assert on. Answers derive
  from the request alone; the only state is per session id (project, log epoch,
  message list, whether a turn is still running). No queues, no counters, no
  reset between journeys.
- [`server.ts`](../mocks/worker/server.ts) — binds the profile to the canonical
  `:3017` and owns its lifecycle.

To add a journey, add a responder branch (and its exported fixture) to
`profile.ts`, then assert it from a spec under `agent-code/`. A scenario never
lives in the chatbot's application code: if a journey needs new worker behaviour,
it needs a new responder, not a route.

## Commands

```bash
pnpm test:e2e                  # whole suite (root: pnpm --filter chatbot test:e2e)
pnpm test:e2e:ui               # Playwright UI mode
pnpm test:e2e:headed           # visible browser
PLAYWRIGHT_ARGS=--reporter=line pnpm --filter chatbot test:e2e   # line reporter
pnpm stop:test                 # afterwards: stop :3001, the mock :4001, the worker :3017 and the test DB
```

`pnpm verify:full` runs this suite together with both vitest profiles and the
Model Gateway's Python suite; see
[`packages/chatbot/tests/AGENTS.md`](../AGENTS.md#execution-profiles).
