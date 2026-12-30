# 01: Protocolo de Comment Threads, validación, herramienta `reply_to_comment` y proyección en Worker

**What to build:** implementar la base completa en `packages/coding-agent` para recibir comentarios estructurados en `sendPrompt`, validarlos antes de abrir el Turn o rebobinar en Message Edit, inyectar el XML escapado para el modelo, registrar la extensión first-party `comment-threads` (`reply_to_comment`), emitir el evento `CUSTOM` de inicio de Turn en `message_end` y proyectar `commentThreads` + `activeTurnThreadIds` en `BranchTranscriptProjector` y `SessionSnapshot` (spec D1–D5).

- [ ] **Contrato en `coding-agent/protocol` y `src/agui/agui-event.ts`:**
      - Definir `CommentAnchor` (`file` | `response`), `CommentThreadMessage` (`id`, `author`, `text`, `userMessageId`, `timestamp`), `CommentThread` (`id`, `anchor`, `resolved`, `messages`) y `OutgoingComment` (`{ threadId, text }` | `{ anchor, text }`).
      - Añadir `comments?: OutgoingComment[]` a `SendPromptParams`.
      - Añadir `commentThreads?: CommentThread[]` y `activeTurnThreadIds?: string[]` (opcionales) a `SessionSnapshot`.
      - Añadir la variante única `CODING_AGENT_COMMENT_THREADS_TURN_STARTED` (`coding_agent_comment_threads_turn_started`) a `KnownAguiEvent` y su type guard en `src/agui/agui-event.ts`.
- [ ] **Validación fail-fast en `TurnRunner.sendPrompt` (antes de abrir Turn y antes de `navigateTree`):**
      - Validar límites: máx. 25 comentarios por envío, `text` no vacío (<= 8.000 chars), `excerpt` <= 4.000 chars / 120 líneas, `1 <= startLine <= endLine`, y `isSafeRelativePath` en `anchor.path` (`400` / `InvalidParamsError`).
      - En Message Edit, proyectar el prefijo superviviente de la rama **antes** de rebobinar para validar contra la rama que quedará (un rechazo no altera la sesión).
      - Verificar existencia de cada `threadId` en la rama activa/superviviente (`404` tipado), no duplicar `threadId` en un mismo envío (`400`), existencia de `anchor.messageId` como mensaje `assistant` para `kind: "response"` (`400`), y no crear hilos nuevos con rangos solapados con un hilo abierto ni entre sí (`409 Conflict`).
      - Permitir `prompt === ""` cuando `comments.length > 0`.
- [ ] **Ensamblado XML, escapado seguro y metadato en `user` message:**
      - En `PromptAssembler` / `TurnCollector`, generar `threadId` (para hilos nuevos) y `message.id` exclusivamente en el Worker (ADR 0019).
      - Componer bloques `<comment>` tras `expandLeadingSkillCommands` e inlining de adjuntos: atributos explícitos para `kind="file"` y `kind="response"`, `<excerpt>`, `<previous>` acotado en réplicas (últimos 6 mensajes / 4.000 chars preservando siempre el primer mensaje del hilo) y `<text>`.
      - Escapar delimitadores reservados (`</comment>`, `</excerpt>`, `</previous>`, `</text>`, `<<<ATTACHED_FILE`, `<<<END_ATTACHED_FILE>>>`) sin convertir `<`/`>` genéricos del código a entidades HTML.
      - Persistir `commentInputs` normalizados en el `user` message vía `SessionMessageIdentity` / `<inline:message-identity>` junto a `messageId` y `clientPromptText`.
- [ ] **Extensión first-party `src/extensions/comment-threads/`:**
      - Registrar como named inline factory en `src/workspace/extension-factories.ts` y excluirla en Subagents mediante `selectExtensionFactories()` (sin añadir archivos legacy fuera de `src/`).
      - Estado del Turn activo (`ActiveTurnComments`) asociado 1:1 al `SessionManager` vía `WeakMap` privado (ADR 0017, cero estado global), reseteado en `TurnCollector.stop()`.
      - Herramienta `reply_to_comment({ threadId, text })`: rechaza con `isError: true` si `threadId` no espera respuesta en este Turn, ya fue contestado o `text` está vacío; en éxito marca contestado y devuelve `details: { threadId, text, userMessageId, anchorLabel, messageId, timestamp }`.
      - Hook `before_agent_start`: inyectar instrucciones de uso de `reply_to_comment` solo cuando el Turn lleva comentarios.
- [ ] **Proyección en `BranchTranscriptProjector` y emisión en `TurnCollector`:**
      - Proyectar `commentThreads` en la misma pasada de `projectBranchTranscript()`: `user.commentInputs`, `toolResult` de `reply_to_comment` con `isError !== true` leyendo `details` (inmune a llamadas rechazadas/abortadas y a `Steering` mid-Turn), y `custom("comment_thread_resolved", { threadId, resolved })` (con reapertura implícita tras réplica del usuario).
      - Asegurar que `splitAttachedFiles` nunca analice la sección de comentarios al recargar.
      - En `TurnCollector`, emitir `coding_agent_comment_threads_turn_started` en `message_end` del mensaje `user` inicial (sincronizado con `isSyncPoint` / `snapshotCursorSeq`) y exponer `activeTurnThreadIds` en `SessionQueries.getSessionSnapshot()`.
- [ ] **Tests unitarios (Worker HTTP transport con workspace aislado y Model Gateway simulado):**
      - Nueva suite `packages/coding-agent/tests/unit/sessions/comment-threads.test.ts` cubriendo: envío con comentarios nuevos (archivo y respuesta) y réplicas, envío sin prompt, respuestas vía `reply_to_comment`, `Steering` / `Pending Message` mid-Turn conservando `userMessageId`, llamadas rechazadas/abortadas no proyectadas, cancelación / Turn sin respuesta, Message Edit (validación previa sin rebobinar + descarte de `Abandoned Branch`), recarga desde disco, sintaxis reservada (`</comment>`, `/skill:`, `<<<ATTACHED_FILE`), truncado de `<previous>`, límites/errores `400`/`404`/`409`, y Subagent sin herramienta.
      - Verificar `pnpm --filter coding-agent test:unit` y `pnpm verify:fast`.

**Blocked by:** ninguno

**Status:** ready-for-agent
