# 02 · Puerta de persistencia DB (`attachMessageIdentityGate`), `SessionMessageIdentity` y extensión de identidad

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`
Blocked by: 01

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §4, §5 (L1–L8), §6.1, §6.2, §6.3, §11.

## Qué construir

Implementar los dos componentes centrales que convierten la sesión de Pi en una DB append-only con PK inmutable (`messageId: string`, `NOT NULL UNIQUE`) generada exclusivamente en el Worker, junto con la extensión first-party que sella los mensajes antes de `session.subscribe` y `appendMessage`.

## Diseño concreto

1. **Helpers de contrato en disco** (p. ej. `src/session/message-identity.ts`):
   - `readMessageId(message)`: lee `nonEmptyString(message.messageId)`.
   - `readPersistedMessageId(entry)`: `nonEmptyString(entry.message.messageId) ?? nonEmptyString(entry.message.clientMessageId) ?? entry.id`.
   - `stampMessageId(message, id)`: estampa `messageId` (clonando `{ ...message, messageId: id }` si el objeto estuviera congelado).
2. **Puerta de persistencia (`attachMessageIdentityGate`)** aplicada en el único helper que crea o abre `SessionManager`, usado en los 3 sitios del Worker (`SessionRegistry.loadSessionFromDisk`, `SessionRegistry.resolveColdEntry` y `CodingAgentWorkspace.runSubagent`):
   - Sembrado del `Set<string>` en `open()` leyendo `readPersistedMessageId(entry)` de `getEntries()`, **tolerando** duplicados históricos de `clientMessageId` ya presentes en sesiones antiguas en disco.
   - **`NOT NULL`:** si `message.messageId` falta o está vacío:
     - registra `log.warn("session.message_id_missing_at_persist", ...)` si `message.role` es `"user" | "assistant" | "toolResult"`,
     - asigna `crypto.randomUUID()` antes de delegar al `appendMessage` original (cubre `bashExecution`, `system` y extensiones de terceros sin warnings falsos).
   - **`UNIQUE` (fail-fast):** si `message.messageId` ya está en el `Set`, registra `log.error("session.duplicate_message_id_at_persist", ...)` y **lanza excepción (`throw`)** antes de escribir al JSONL. Tras un `appendMessage` exitoso, añade el id al `Set`.
3. **Gestor por sesión (`SessionMessageIdentity`)**:
   - Una instancia por `SessionManager` envuelto, creada en `attachMessageIdentityGate` y asociada vía `WeakMap<SessionManager, SessionMessageIdentity>` (`getSessionMessageIdentity(sessionManager)`).
   - Estado por Turn y API mínima:
     - `setPendingPromptUser(id, clientPromptText)` / `consumePendingPromptUser()`,
     - `startAssistant()` / `currentAssistantId()` / `takeActiveAssistantId()`,
     - `getOrCreateToolResultId(realToolCallId)` / `takeToolResultId(realToolCallId)`,
     - `resetTurn()` limpiando **los tres** (`pendingPromptUser`, `activeAssistantId`, `toolResultIds`).
4. **Extensión first-party de identidad (`src/extensions/message-identity/index.ts`)**:
   - Resuelve `SessionMessageIdentity` con `ctx.sessionManager` en cada hook.
   - Se registra **incondicionalmente en `makeCreateRuntime`** (`src/runtime/runtime-factory.ts`), de modo que cubre sesiones padre, recargas de disco, Subagents y `SessionRegistry` standalone en tests.
   - Hook `message_start`:
     - `role === "user"`: si no tiene `messageId`, consume `pendingPromptUser` (estampando `messageId` y `clientPromptText` en sitio) o genera `crypto.randomUUID()` si es un mensaje encolado (`followUp`/`steer`) sin `pendingPromptUser`.
     - `role === "assistant"`: genera `activeAssistantId = identity.startAssistant()` y lo estampa en el clon `event.message`.
   - Hook `message_end`:
     - `role === "user"`: fallback idempotente **solo si `!readMessageId(event.message)`** (nunca sobrescribe un `messageId` ya sellado en `message_start`).
     - `role === "assistant"`: consume `id = identity.takeActiveAssistantId() ?? crypto.randomUUID()` y devuelve `{ message: { ...event.message, messageId: id } }` para `_replaceMessageInPlace`.
     - `role === "toolResult"`: consume `id = identity.takeToolResultId(event.message.toolCallId) ?? crypto.randomUUID()` y devuelve `{ message: { ...event.message, messageId: id } }`.

## Criterios de aceptación

- [x] `SessionManager` solo se crea/abre a través del helper con `attachMessageIdentityGate` en `SessionRegistry` y `CodingAgentWorkspace.runSubagent`.
- [x] `SessionMessageIdentity` queda asociada 1:1 al `SessionManager` (sin estado global por proceso) y la extensión de identidad se registra siempre en `makeCreateRuntime`.
- [x] Tests unitarios de la puerta DB:
  - mensaje sin `messageId` (`bashExecution`, `system`, extensión externa) recibe `messageId` al persistir sin warning de anomalía;
  - `user`/`assistant`/`toolResult` sin `messageId` en `appendMessage` recibe `messageId` y registra `session.message_id_missing_at_persist`;
  - intento de persistir un `messageId` duplicado registra `session.duplicate_message_id_at_persist`, lanza `throw` y **no** escribe en el JSONL;
  - `open()` sobre un JSONL histórico con `clientMessageId` duplicados siembra el `Set` sin fallar y respeta `messageId ?? clientMessageId ?? entry.id`.
- [x] Tests de la extensión de identidad verificando: `user` inicial (sin doble sellado entre `message_start` y `message_end`), `user` encolado, `assistant` (`_replaceMessageInPlace` sobre `finalMessage`), `toolResult` (con y sin `tool_execution_end` previo) y `resetTurn()`.
- [x] `pnpm --filter coding-agent test:unit` y `pnpm verify:fast` en verde.

## Fuera de alcance

- Cablear `TurnCollector` y `PiToAguiTranslator` para consumir `SessionMessageIdentity` (ticket 03).
- Cambios en `use-coding-agent.ts` o `BranchTranscriptProjector` (tickets 04 y 05).
