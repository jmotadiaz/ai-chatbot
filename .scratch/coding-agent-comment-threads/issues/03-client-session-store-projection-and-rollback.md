# 03: Store de sesión, proyección cliente en vivo desde tools, rollback seguro y `PendingCommentsStore`

**What to build:** extender el estado headless del Coding Agent UI (`PendingCommentsStore`, `CodingAgentSessionStore`, `agent-event-reducer` y `TranscriptProjector`) para hidratar hilos, aplicar el evento `CUSTOM` de inicio de Turn de forma idempotente, proyectar respuestas en directo desde los eventos estándar de `reply_to_comment`, derivar estados sin falsos positivos entre Turns y garantizar rollback limpio ante rechazos previos a `RUN_STARTED` (spec D1, D2, D4, D5, D6).

- [ ] **`PendingCommentsStore` (`lib/features/code/pending-comments*`):**
      - Añadir `threadId?: string` opcional a `FilePendingComment` y `ResponsePendingComment` manteniendo compatibilidad total con borradores previos en `localStorage`.
      - Añadir operación `merge(comments)` (o `restore`) para reincorporar comentarios rechazados sin sobreescribir nuevos borradores creados por el usuario.
      - En `countByFile`, contar solo comentarios pendientes nuevos (`!comment.threadId`) para no duplicar réplicas a hilos ya abiertos.
      - Impedir duplicados/solapamientos en `upsert` para comentarios nuevos sobre la misma línea/rango.
- [ ] **`CodingAgentSessionStore` y `agent-event-reducer.ts`:**
      - Extender `PublicSnapshot` con `commentThreads: readonly CommentThread[]` y `activeTurnThreadIds: readonly string[]`, hidratados desde `initialSnapshot` y `loadSnapshot()`.
      - Reducir `coding_agent_comment_threads_turn_started` de forma **idempotente** (merge por `thread.id`, deduplicación por `message.id`, actualización de `activeTurnThreadIds`).
      - Limpiar `activeTurnThreadIds` en `RUN_FINISHED` y `RUN_ERROR`.
      - Añadir comando `setCommentThreadResolved(threadId, resolved)` (inerte en modo `readonly`) que invoca la ruta Bridge `resolve` y actualiza `commentThreads` en el snapshot del store.
      - **Envío estructurado y rollback seguro en `sendMessage`:**
        - Aceptar `comments?: OutgoingComment[]` en `SendMessageOptions` y enviarlos en `forwardedProps.comments`.
        - Distinguir fallo **antes de `RUN_STARTED`** de error/desconexión **después de `RUN_STARTED`** (ej. retorno `{ accepted: boolean; rejectedBeforeStart?: boolean }` o semántica equivalente).
        - Si falla antes de `RUN_STARTED`, revertir el mensaje optimista `optimistic-…` también en envíos normales (no solo en Message Edit) y señalar al caller que restaure los comentarios rechazados.
- [ ] **`TranscriptProjector` (`lib/features/code/transcript-projector.ts`) y `useCodingAgent`:**
      - Recibir `commentThreads` y `activeTurnThreadIds` en `ProjectTranscriptArgs`.
      - Proyectar en vivo las respuestas del Turn activo desde las tool calls `reply_to_comment` con `status === "ok"` (`!toolErrors.has(toolCallId)`), asociando cada respuesta al `userMessageId` del último mensaje `author: "user"` del propio `threadId` (inmune a `Steering` mid-Turn) y deduplicando contra los mensajes ya presentes en `commentThreads`.
      - Exponer en `TranscriptProjection`:
        - `commentThreads` efectivos (persistidos + respuestas en vivo del Turn activo).
        - `commentThreadStatus(thread)` derivado con la regla D1 (`"replying"` solo si `isRunning && activeTurnThreadIds.includes(thread.id)` y aún sin respuesta de ese Turn; `"no_reply"` si `!resolved && !replying && lastAuthor === "user"`; `"resolved"` / `"answered"`).
        - Tarjetas indexadas por `userMessageId` para que el chat las pinte en una sola pasada.
      - En `describeToolCall` (`tool-summary.ts`), formatear `reply_to_comment` como `"Reply · <anchorLabel>"` (usando `anchorLabel` del resultado o el hilo proyectado).
- [ ] **Tests unitarios (node, sin DOM):**
      - `pending-comments-store.test.ts`: `threadId`, compatibilidad legacy, `merge`, `countByFile` sin duplicar réplicas.
      - `agent-event-reducer.test.ts` y `coding-agent-session-store.test.ts`: hidratación, idempotencia de `coding_agent_comment_threads_turn_started` en replay/reconexión, `setCommentThreadResolved` (éxito y error), rollback pre- vs post-`RUN_STARTED` (incluyendo limpieza de mensaje optimista en envío normal).
      - `transcript-projector.test.ts`: proyección en vivo de `reply_to_comment`, descarte con `isError: true`, herencia de `userMessageId` con `Steering` mid-Turn, no falso positivo de `"Replying…"` en hilo antiguo `"No reply"` durante un Turn posterior, y paso `"Reply · <anchorLabel>"`.
      - Verificar `pnpm verify:fast`.

**Blocked by:** 02

**Status:** ready-for-agent
