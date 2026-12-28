# 01: Proyector de transcripción en una pasada (`TranscriptProjector`) y migración de `useCodingAgent`

**What to build:** sustituir la proyección en varias pasadas (`groupItems` → `buildConversationBlocks` + recorrido inverso de `turnFiles` + `responseCommentTargets`) por un único módulo puro `TranscriptProjector` en `packages/chatbot`, exponiendo `projection: TranscriptProjection` desde `useCodingAgent` (D3) y unificando el conteo del banner de Message Edit con los bloques atenuados.

- [ ] Nuevo módulo puro `lib/features/code/transcript-projector.ts` (sin React ni DOM):
      - `projectTranscript(args: ProjectTranscriptArgs): TranscriptProjection` recibe
        `messages`, `toolErrors`, `toolTimings`, `turnFiles`, `isRunning`, `project?` y
        `enableResponseComments?: boolean` (default `true`).
      - Devuelve `{ blocks: readonly TranscriptBlock[]; turnFilesByBlockId: ReadonlyMap<string, readonly TurnChangedFile[]> }`
        en una sola pasada, absorbiendo el pairing de `group-items.ts` (descarte de `tool`
        huérfanos sin `console.debug` por render), la partición en ciclos de `react-cycles.ts`
        (conservando `assistantOriginId` / `REASONING_SUFFIX` y omitiendo bloques assistant vacíos)
        y la asignación de `commentTarget` (solo si `enableResponseComments !== false`, únicamente
        en el último `response` no vacío de cada Turn cerrado).
      - `selectAbandonedBranch(projection, editingMessageId)` devuelve índice/rango atenuado y
        `discardedMessageCount` (bloques `user` + `response` posteriores al editado, excluyendo
        `cycle`; la atenuación `data-abandoned` cubre todo el sufijo de `blocks` incluido cualquier
        `cycle`).
- [ ] Migrar `findOrphanedResponseComment` para aceptar `TranscriptProjection` (comprobando
      bloques `block.kind === "response"`) en lugar de `AgentItem[]`.
- [ ] Actualizar `useCodingAgent` (`lib/features/code/hooks/use-coding-agent.ts`):
      - `UseCodingAgentResult` y `ReadonlyCodingAgentResult` sustituyen `items: AgentItem[]` por
        `projection: TranscriptProjection`, memoizado con
        `[state.messages, state.toolErrors, state.toolTimings, state.turnFiles, state.isRunning, project, isReadonly]`
        pasando `enableResponseComments: !isReadonly`.
- [ ] Actualizar consumidores:
      - `useAgentConversationScroll` pasa a recibir `{ blockCount: number }`.
      - `AgentConversation` recibe `projection: TranscriptProjection` (deja de llamar a
        `buildConversationBlocks`, al bucle inverso de `turnFiles` y a `responseCommentTargets`),
        usa `selectAbandonedBranch` para `data-abandoned` y pasa `block.commentTarget?.turnNumber`
        a `AgentMessage`.
      - `AgentCodeChat` consume `projection`, usa `selectAbandonedBranch` para el banner de
        Message Edit y pasa `projection` a `findOrphanedResponseComment`.
      - `SubagentSessionView` pasa `projection` del modo `readonly` a `AgentConversation` (sin
        `commentTarget` gracias a `enableResponseComments: false`).
- [ ] Tests:
      - Nuevo `transcript-projector.test.ts` (node): absorbe y amplía `group-items.test.ts`,
        `react-cycles.test.ts` y `response-comments.test.ts`, más tests de `selectAbandonedBranch`
        (incluyendo turnos con múltiples ciclos, reasoning, assistant sin texto y turno solo-`cycle`)
        y verificación de `enableResponseComments: false`.
      - Actualizar `use-coding-agent.readonly.test.tsx`, `agent-conversation` y `message-edit-chat`.
      - Verificar `pnpm verify:fast` en verde.

**Blocked by:** ninguno

**Status:** ready-for-agent
