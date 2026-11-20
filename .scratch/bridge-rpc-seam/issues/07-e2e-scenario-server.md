# 07: E2E — servidor de escenarios, borrado del worker-stub in-app

**What to build:** el Test Environment deja de responder el seam con la ruta falsa dentro de
`app/`. Los escenarios del ticket 06 se montan en un mini-servidor HTTP standalone que el
harness de Playwright levanta (patrón Mock Gateway `:4001`), `config.test.ts` apunta a él, y la
ruta `worker-stub` se elimina del árbol de producción. E2E gana los journeys de error hoy
imposibles.

**Blocked by:** 06 (usa sus escenarios y el adaptador de servidor; los journeys de error
requieren los framings del ticket 04, ya mergeados entonces).

**Status:** ready-for-agent

- [ ] Adaptador test-server del toolkit de escenarios (coding-agent): servidor Node standalone
  con el mismo dispatcher que el adaptador MSW, cero lógica duplicada, en un puerto propio
  (p. ej. `:3017`; verificar colisiones con `pnpm stop:dev`/`stop:test`).
- [ ] Harness de Playwright: arranque en `globalSetup` (mismo patrón de vida que PostgreSQL
  `:5434` y Mock Gateway `:4001`) y teardown.
- [ ] `packages/config/src/config.test.ts:22`:
  `codingAgentWorkerUrl: "http://localhost:3017"` (fin del loopback: hoy el servidor Next se
  auto-fetchea vía `:3001/api/agent/code/worker-stub`).
- [ ] Migrar los journeys enlatados actuales a escenarios con los mismos outputs (keywords
  "artifact" → link publicado, "list files" → tool calls, reconnect): nada se pierde.
- [ ] Journeys nuevos de E2E: (a) Message Edit rechazado con turno corriendo → banner visible en
  el composer y el draft se conserva; (b) reinicio de "worker" (escenario de epoch mismatch) →
  409 → reset de cursor → re-sincronización. Son las garantías de ADR 0007/0015 hechas E2E.
- [ ] Borrar `packages/chatbot/app/(chat)/api/agent/code/worker-stub/` por completo. El árbol
  `app/` queda solo con rutas de producción.
- [ ] Actualizar documentación de perfiles: `packages/chatbot/tests/AGENTS.md` y
  `packages/chatbot/tests/e2e/README.md` (el "worker stub" del Test Environment pasa a ser el
  "scenario server" del toolkit de coding-agent).
- [ ] `pnpm verify:full` en verde (E2E incluido).

## Comments

### Decisión conversada con el operador

El MSW de vitest no puede interceptar tráfico cross-proceso, así que E2E necesita un servidor
HTTP real; la redirección va por la config de Environment (plug ya existente, ADR 0011) — hoy ya
apunta a un worker falso, solo cambia qué responde en esa URL.
