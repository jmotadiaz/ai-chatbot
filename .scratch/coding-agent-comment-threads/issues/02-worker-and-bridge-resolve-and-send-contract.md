# 02: RPC `setCommentThreadResolved`, contrato del Bridge y escenarios `coding-agent/testing`

**What to build:** añadir la operación RPC `setCommentThreadResolved` en el Worker (con carga cold desde disco y guardia contra Turns en marcha), extender el toolkit `coding-agent/testing` y la suite de conformance, y cablear las rutas del Coding Agent Bridge en `packages/chatbot` para enviar comentarios estructurados y resolver/reabrir hilos (spec D2, D6).

- [ ] **Worker (`packages/coding-agent`):**
      - Nuevo método `setCommentThreadResolved({ sessionId, project, threadId, resolved })`:
        - Hidrata la sesión mediante `resolveSessionEntry(sessionId, project)` para soportar sesiones cold desde disco.
        - Rechaza con `404` si la sesión o `threadId` no existen en la rama activa.
        - Rechaza con `409 Conflict` si `session.isStreaming || entry.activeRun`.
        - Persiste `sessionManager.appendCustomEntry("comment_thread_resolved", { threadId, resolved })` y devuelve `{ threadId, resolved }`.
      - Exponer el método en el dispatcher RPC (`/rpc`), `WorkerClient` (`coding-agent/client`) y tipos en `coding-agent/protocol`.
- [ ] **Toolkit `coding-agent/testing` y conformance:**
      - Extender `WORKER_SCENARIOS` y `createWorkerScenario()` con `setCommentThreadResolved` (éxito y `409` en Turn activo) y `commentThreads` / `activeTurnThreadIds` en `SessionSnapshot`.
      - Actualizar `tests/unit/conformance/rpc-conformance.test.ts` probando los nuevos escenarios contra `startHttpTransport` real.
- [ ] **Coding Agent Bridge (`packages/chatbot`):**
      - Actualizar `POST /api/agent/code` (`app/(chat)/api/agent/code/route.ts`):
        - Leer y validar `forwardedProps.comments` (estructura, límites de tamaño/cantidad, `1 <= startLine <= endLine`, `isSafeRelativePath` en `anchor.path`); rechazar con `400` si es inválido.
        - Permitir prompt vacío cuando `comments.length > 0` y pasar `comments` a `client.sendPrompt`.
        - Si la sesión aún no tiene `label` y el primer mensaje no tiene texto, calcular la etiqueta con `labelFromFirstPrompt(comments[0].text)`.
      - Nueva ruta `POST /api/agent/code/sessions/[sessionId]/comment-threads/[threadId]/resolve`:
        - Autorizar la sesión mediante `authorizeCodingAgentSession` (ADR 0018).
        - Validar cuerpo `{ resolved: boolean }` (`400` si falta o no es booleano).
        - Invocar `client.setCommentThreadResolved({ sessionId, project: access.project, threadId, resolved })` y mapear errores con `workerErrorResponse`.
      - Propagar `commentThreads` y `activeTurnThreadIds` en `SessionSnapshot` y los helpers de bootstrap SSR del Bridge (`lib/features/code/bridge/session-data.ts`).
- [ ] **Tests:**
      - Tests unitarios del Worker para `setCommentThreadResolved`: carga cold desde disco, `404` por sesión/hilo inexistente, `409` durante Turn activo, persistencia de `resolved: true` y `false` tras recarga y reapertura implícita tras réplica.
      - Tests unitarios de rutas del Bridge (`setupWorkerHarness`): validación de `forwardedProps.comments`, envío sin prompt + guardado de `label`, ruta `resolve` (autorización, `400`, `404`, `409`, `200`).
      - Verificar `pnpm verify:fast`.

**Blocked by:** 01

**Status:** ready-for-agent
