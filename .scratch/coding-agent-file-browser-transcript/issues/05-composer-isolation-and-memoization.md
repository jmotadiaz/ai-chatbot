# 05: Aislamiento del estado del composer y restauración de memoización en `AgentMessage`

**What to build:** restaurar la memoización real de `AgentMessage` y evitar re-renders de `AgentConversation`, `ReActCycleView` y `TurnFilesChanged` en cada pulsación de tecla en el composer de `AgentCodeChat`, eliminando también el `.filter()` de comentarios por bloque en render.

- [ ] Aislar el estado volátil del borrador del composer (`input`, `files`, `selectedSkills`,
      `attachmentError`, `parkedDraft`, `editBaseline` y `usePromptRefiner`) en un subcomponente
      dedicado por debajo de `AgentCodeChat` (o en un contenedor hermano de `AgentConversation`),
      de modo que cambiar `input` no re-renderice `AgentCodeChat` ni el árbol de conversación.
- [ ] Coordinar la entrada en modo Message Edit (`editingMessageId` + señal/callback estable de
      petición de edición) de forma que `onEditUserMessage` tenga referencia estable (`useCallback`
      sin depender de `input`, `files` ni `selectedSkills`).
- [ ] Pasar `responseCommentsByMessageId` (mapa estable procedente de `PendingCommentsStore`) a
      `AgentConversation` y resolver `responseComments={responseCommentsByMessageId?.get(block.message.id)}`
      sin crear arrays nuevos con `.filter()` en cada render del `.map()`.
- [ ] Verificar que `AgentMessage` y `AgentResponse` no importan tipos de `components/code/file-browser/`
      sino de `lib/features/code/pending-comments/types`.
- [ ] Tests:
      - Test de componente en `agent-code-chat` / `agent-message`: con un transcript cargado de
        varios turnos, teclear múltiples caracteres en el composer no re-renderiza los
        `AgentMessage` cuyas props no cambiaron (verificado mediante spy/contador de render o
        invariancia de referencias).
      - Verificar que siguen pasando todas las suites de Message Edit, attachments, refiner y
        colas (`agent-code-chat-*`, `message-edit-chat`).
      - Verificar `pnpm verify:fast` en verde.

**Blocked by:** 01, 03

**Status:** ready-for-agent
