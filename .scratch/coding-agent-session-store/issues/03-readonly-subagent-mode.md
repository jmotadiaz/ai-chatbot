# 03: Modo solo lectura del store para Subagent y ruta BFF de lookup

**What to build:** la vista de Subagent consume el store en modo solo lectura sin fingir un
modelo, y `SubagentToolLink` resuelve la sesión hija vía una ruta del Bridge en vez de importar
el módulo `"use server"`.

- [ ] Args del hook discriminados por modo (D3): interactivo (defecto, con `modelId`/
      `thinkingLevel`) o `{ mode: "readonly" }` sin modelo. En readonly el store no acepta
      `runAgent` ni posts de colas: `sendMessage` resuelve `false` y el resto son inertes;
      connect/snapshot/suscripción funcionan igual.
- [ ] `SubagentSessionView` usa el modo readonly y borra el `modelId: ""` ficticio; sigue
      consumiendo solo `items`, `isRunning`, `status` y `turnFiles`.
- [ ] Nueva ruta `GET /api/agent/code/sessions/[sessionId]/subagent?toolCallId=…` (D4): autoriza
      por el padre con el guardián del Bridge y responde `{ subSessionId }` vía el RPC
      `getSubagentSessionForToolCall`. `SubagentToolLink` la consume con `fetch` en su efecto
      actual (mismo render nulo mientras carga o si falla).
- [ ] Se borra `getSubagentSessionAction` de `actions.ts` (único consumidor: el link) y los
      mocks de esa acción en las suites que la referencian.
- [ ] Tests: `subagent-session-view` y `subagent-tool-link` sin mock de server action (ruta por
      MSW); test de ruta nuevo para autorización por el padre (padre ajeno → 404) siguiendo el
      patrón de `capabilities-route.test.ts` / `subagent-connect-authorization.test.ts`.

**Blocked by:** 01

**Status:** ready-for-agent
