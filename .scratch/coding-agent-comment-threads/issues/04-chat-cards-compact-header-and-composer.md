# 04: Tarjetas de hilos en el Chat, cabecera compacta sin prompt, composer y Message Edit

**What to build:** actualizar el flujo de envío en el composer del chat para usar comentarios estructurados (con soporte para envíos sin prompt, rollback limpio y Message Edit sin restaurar comentarios) y renderizar las tarjetas de Comment Threads bajo cada mensaje de usuario en `AgentConversation` (spec D2, D8, D9).

- [ ] **Composer y envío (`AgentCodeChatComposer` y `AgentCodeChat`):**
      - Dejar de aplanar comentarios en el prompt con `serializeComments`: enviar `pendingComments` mapeados a `OutgoingComment[]` a través de `sendMessage(..., { comments, branchFromMessageId })`.
      - Permitir enviar con `input` vacío cuando `pendingComments.length > 0` (eliminando el bloqueo por prompt vacío).
      - Si `sendMessage` reporta rechazo previo a `RUN_STARTED`, restaurar esos comentarios en `PendingCommentsStore` mediante `merge` (sin pisar nuevos pendientes).
      - Derivar `firstPromptLabel` en `AgentCodeChat` desde el primer comentario del primer Turn cuando el texto del primer mensaje esté vacío (en paridad con el Bridge).
      - **Message Edit (D9):**
        - Cargar únicamente el texto del prompt y los skills del mensaje editado; **no** modificar `PendingCommentsStore`.
        - Si el mensaje editado tenía comentarios asociados, mostrar aviso en `edit-message-banner` indicando que los comentarios de ese mensaje no se restauran y se descartarán al enviar.
        - Actualizar `findOrphanedResponseComment` para comprobar los pendientes actuales contra el prefijo superviviente al rewind cuando `editingMessageId` está activo.
      - Permitir seguir creando/editando/borrando pendientes durante un Turn activo (sin viajar en `followUp` / `steer`, que siguen siendo solo texto plano).
- [ ] **Cabecera compacta en envíos sin prompt (`UserMessage` / `AgentMessage`):**
      - Cuando un bloque `user` no tiene texto, archivos ni skills pero sí comentarios asociados, renderizar una cabecera compacta dentro de `data-role="user"` (ej. `"2 comments"`) con su botón de Message Edit operativo y ancla válida para la navegación Prev/Next (`ChatNavigation`).
- [ ] **Tarjetas de hilos en el Chat (`components/code/comments/comment-thread-cards.tsx` + `AgentConversation`):**
      - Renderizar bajo cada mensaje de usuario con comentarios un panel con una tarjeta por comentario mostrando el intercambio de ese Turn (`user` + respuesta del agente o estado).
      - Tarjetas del último mensaje con comentarios abiertas por defecto; las anteriores plegadas con resumen de una línea y badge (`Replying…` con `role="status"`, `No reply`, `Resolved`).
      - Respuestas renderizadas con Markdown y bloques de código.
      - Solo la última tarjeta de cada hilo muestra:
        - Caja `"Reply…"` / `"Reply to reopen…"` con botón `"Add to message"` y atajo `Cmd/Ctrl+Enter` (sin `"Send now"` ni `"Resend"`).
        - Controles `"Resolve"` / `"Reopen"` (desactivados mientras `isRunning`).
      - Las tarjetas anteriores del mismo hilo muestran `"Continues in a later message"` con botón `"Show"` que expande y desplaza hacia la última tarjeta.
      - Cada tarjeta ofrece `"Open file"` (navega a `/files` en el archivo correspondiente) o `"Show in response"` (desplaza/resalta la respuesta en el chat).
      - En `SubagentSessionView` (modo `readonly`), no renderizar hilos ni acciones.
- [ ] **Tests de componentes:**
      - Actualizar y añadir tests en `packages/chatbot/tests/unit/agent-code/`: envío estructurado, envío sin prompt + cabecera compacta + etiqueta de sesión, rollback ante rechazo pre-`RUN_STARTED`, tarjetas abiertas/plegadas, estados `Replying…`/`No reply`/`Resolved`, `Resolve`/`Reopen` desactivados durante Turn, `"Continues in a later message"`, y Message Edit con aviso sin alterar `PendingCommentsStore`.
      - Verificar `pnpm verify:fast`.

**Blocked by:** 03

**Status:** resolved

## Comments

- **2026-12-30 — Corrección de diseño del operador:** todas las tarjetas de comentarios bajo el mensaje de usuario se muestran **plegadas por defecto** (también las del último mensaje con comentarios y tras recargar), con resumen de una línea + badge de estado, y solo se abren al pulsar su cabecera (o con `"Show"` desde una tarjeta anterior del mismo hilo). Se elimina la lógica de apertura automática del último mensaje; el estado se reduce a un único `Set` de `cardKey` abiertas manualmente. Los ADR 0021/0022 no especifican apertura de tarjetas (sin cambios); `spec.md` (US 16, D8, Testing Decisions) actualizada.
