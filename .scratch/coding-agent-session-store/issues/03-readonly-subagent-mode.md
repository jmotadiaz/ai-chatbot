# 03: Modo solo lectura del store para Subagent y ruta BFF de lookup

**What to build:** la vista de Subagent consume el store en modo solo lectura sin fingir un
modelo, y `SubagentToolLink` resuelve la sesión hija vía una ruta del Bridge en vez de importar
el módulo `"use server"`.

- [x] Args del store y del hook discriminados por modo (D3): interactivo (defecto, con `modelId`/
      `thinkingLevel`) o `{ mode: "readonly" }` sin modelo. En readonly el store no acepta
      `runAgent` ni posts de colas (`sendMessage` resuelve `false` y el resto son inertes;
      connect/snapshot/suscripción funcionan igual), y `useCodingAgent` expone overloads de
      TypeScript que devuelven `ReadonlyCodingAgentResult` (sin `sendMessage`, colas ni `cancel`)
      para detectar mal uso en compilación.
- [x] `SubagentSessionView` usa el modo readonly y borra el `modelId: ""` ficticio; sigue
      consumiendo solo `items`, `isRunning`, `status` y `turnFiles`.
- [x] Nueva ruta `GET /api/agent/code/sessions/[sessionId]/subagent?toolCallId=…` (D4): autoriza
      por el padre con el guardián del Bridge y responde `{ subSessionId }` vía el RPC
      `getSubagentSession` del `WorkerClient`. `SubagentToolLink` la consume con `fetch` en su
      efecto actual (mismo render nulo mientras carga o si falla).
- [x] Se borra `getSubagentSessionAction` de `actions.ts` (único consumidor: el link) y se limpia
      el `vi.mock("@/lib/features/code/actions")` en las 10 suites que lo arrastraban por el
      import transitivo (`subagent-tool-link`, `subagent-session-view`, `tool-call-detail`,
      `tool-call-group`, `react-cycle`, `agent-message`, `user-message-skills`,
      `agent-conversation-steering-bubble`, `use-coding-agent.optimistic-reconciliation`,
      `coding-agent-skeletons`), sustituyendo `subagent-session-action.test.ts` por el test de la
      nueva ruta BFF.
- [x] Tests: `subagent-session-view` y `subagent-tool-link` sin mock de server action (ruta por
      MSW); test de ruta nuevo para autorización por el padre (padre ajeno → 404) siguiendo el
      patrón de `capabilities-route.test.ts` / `subagent-connect-authorization.test.ts`; test de
      tipo/comportamiento para el modo readonly del store y del hook.

**Blocked by:** 01

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)
