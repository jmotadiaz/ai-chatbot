# 03: El cliente encuadra respuestas JSON de error; routes BFF mapean a HTTP

**What to build:** un rechazo pre-stream del worker (Message Edit ocupado, sesión inexistente,
modelo bloqueado) llega hoy al usuario como un stream SSE vacío que nunca falla. Después de este
ticket, el cliente (ya en `coding-agent/client`, ticket 02) lo detecta y lanza
`WorkerRpcError(code)`, y el route de `sendPrompt` del chatbot responde con el status HTTP
correspondiente para que el hook muestre el banner.

**Blocked by:** 02.

**Status:** ready-for-agent

- [ ] En `coding-agent/client`: `sendPrompt` y `connectToSession` hoy solo chequean `!res.ok` y
  devuelven el body como stream. Añadir: si `Content-Type: application/json` → parsear el
  JSON-RPC y lanzar `WorkerRpcError(message, code)`; si el JSON no parsea, error explícito con el
  fragmento. Extraer la detección a un helper privado compartido por ambos métodos de stream
  (misma decisión de framing, un solo sitio).
- [ ] `packages/chatbot/app/(chat)/api/agent/code/route.ts`: hoy un throw de
  `client.sendPrompt` escala como 500 vía `withAuth`. Mapear con `workerErrorDetails` a status
  HTTP: código 409 → 409, "Session not found" → 404, validaciones → 400, resto → 500, con el
  mensaje del worker verbatim en el body (mismo contrato US8/US18 que ya respeta `queue.ts`).
- [ ] `connect/route.ts`: la rama `err.message.includes("Cursor epoch mismatch")` queda como está
  (su reactivación es parte del ticket 04); el mapeo genérico de errores del worker aplica igual.
- [ ] Test unitario del lado coding-agent: el cliente contra una respuesta 200+JSON-RPC-error
  lanza `WorkerRpcError` con el código preservado. El test del route del chatbot que lo consume
  se añade con MSW en el ticket 06 (hoy imposible de expresar limpiamente con `vi.mock`).
- [ ] `pnpm --filter coding-agent test:unit`, `pnpm --filter chatbot test:unit
  tests/unit/agent-code/` y `pnpm verify:fast` en verde.

Nota de diseño: este ticket restaura el reporte de errores de Message Edit **sin tocar el
worker** — el worker ya responde 200+JSON-RPC-error hoy; solo el cliente lo estaba tragando.
