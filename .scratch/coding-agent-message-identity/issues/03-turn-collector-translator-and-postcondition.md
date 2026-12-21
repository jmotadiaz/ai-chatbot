# 03 · Integrar `SessionMessageIdentity` en `TurnCollector` y `PiToAguiTranslator` + post-condición de Turn

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`
Blocked by: 02

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §4 (R1), §6.2, §6.3, §6.4, §11.

## Qué construir

Conectar el camino en vivo (`startTurnCollector` y `PiToAguiTranslator`) con `SessionMessageIdentity` para que todo mensaje emitido por streaming o `MESSAGES_SNAPSHOT` lleve exactamente el mismo `messageId` que se persiste en disco, eliminando la derivación por `timestamp` / `toolCallId` del traductor y del collector, y añadiendo la post-condición de coherencia al cierre del Turn.

## Criterios de aceptación

- [x] **`PiToAguiTranslator` (`src/agui/pi-to-agui-translator.ts`):**
  - Recibe `identity` (`SessionMessageIdentity` o puerto mínimo `{ currentAssistantId, getOrCreateToolResultId }`) en `TranslatorContext` (actualizando el re-export en `packages/chatbot/lib/features/code/pi-to-agui-translator.ts` si cambian tipos exportados).
  - Elimina `messageIdDeduper` y la derivación de ids por `timestamp` / `toolCallId` en vivo.
  - En `message_start` de `assistant`, lee `identity.currentAssistantId()` (con fallback defensivo solo si el traductor se invoca en aislamiento sin extensión en tests unitarios puros, o pasando un `SessionMessageIdentity` en tests).
  - En `tool_execution_end`, solicita `identity.getOrCreateToolResultId(realToolCallId)` usando el `event.toolCallId` real de Pi (no el id remapeado por `toolIdMap`).
  - En el fallback `message_end` de `toolResult` (cuando no hubo `tool_execution_end` previo), lee `readPersistedMessageId(event.message)` — ya sellado por la extensión (F3) — sin acuñar un segundo UUID.
  - `reasoning` mantiene `reasoningMessageId(assistantId)`.
- [x] **`TurnCollector` (`src/session/turn-collector.ts`):**
  - Al abrir el Turn, acuña `promptUserId = crypto.randomUUID()` y construye `userTail` preservando `lastClientMessage.content` (adjuntos/imágenes) pero **sobrescribiendo** `id: promptUserId` (descartando el id efímero del cliente).
  - Registra `{ id: promptUserId, clientPromptText: prepared.clientPromptText }` en `SessionMessageIdentity` **incondicionalmente** (tanto en sesiones padre como en Subagents) y llama a `identity.resetTurn()` en `stop()`.
  - Identifica mensajes `user` entregados a mitad de Turn (`followUp` / `steer`) comparando `messageId !== promptUserId` y leyendo `readPersistedMessageId(event.message)` (elimina `userMessageId(ts)` sin deduper y el flag divergente `trackClientMessages` para sellado).
- [x] **Post-condición de coherencia al cerrar el Turn (§6.4):**
  - Registra los `messageId` de filas reales emitidos durante el Turn (`user`, `assistant`, `toolResult`), normalizando `REASONING_MESSAGE_CHUNK` (`${assistantId}-reason` → `assistantId`) y contando `promptUserId` solo cuando `MESSAGES_SNAPSHOT` se llegó a emitir.
  - Al cerrar con `RUN_FINISHED`, verifica que cada `messageId` emitido existe en `getBranch()` con ese mismo `messageId`; si falta alguno, registra `log.error` estructurado (sin mutar el JSONL).
  - Al cerrar con `RUN_ERROR`/aborto, degrada a `log.warn` (o limita `log.error` a mensajes que completaron `message_end`) para no disparar falsos `log.error` ante caídas de red a mitad de stream.
- [x] **Tests sociales y unitarios (ADR 0013):**
  - **Test social de round-trip en disco con Pi real:** ejecuta un Turn real con prompt, `followUp` promovido a `steer`, `assistant` con thinking + herramientas en paralelo y Subagent; reabre la sesión desde disco y verifica que cada mensaje conserva exactamente el mismo id emitido en vivo.
  - **Test de `auto_retry`:** dos intentos consecutivos del asistente (el primero fallido, el segundo exitoso) reciben y persisten dos `messageId` distintos sin colisión.
  - **Test de post-condición:** verifica que un `RUN_ERROR`/aborto a mitad de stream no dispara `log.error` falso y que una discrepancia real en `RUN_FINISHED` sí lo registra.
  - Actualizar `tests/unit/pi-to-agui-translator.test.ts` y `tests/unit/message-ids.test.ts` para el nuevo contrato.
- [x] `pnpm verify:fast` en verde.

## Fuera de alcance

- Reconciliación optimista y `renderKeyByMessageId` en `use-coding-agent.ts` (ticket 04).
- `BranchTranscriptProjector`, borrado de `IdDeduper` / `hydrateState` / `UnknownAguiEvent` (ticket 05).
- Persistencia de `turn-files` en la sesión (ticket 06).
