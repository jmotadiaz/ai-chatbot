# 04 · Render optimista con ids efímeros y reconciliación de `renderKey` en cliente

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`
Blocked by: 03

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §2.3, §6.3.1, §8, §10, §11.

## Qué construir

Dejar de generar ids persistentes o reutilizar `branchFromMessageId` en el cliente (`use-coding-agent.ts`), usando un id efímero local (`optimistic-<uuid>`) durante la ventana previa a `MESSAGES_SNAPSHOT` y manteniendo estable la `key` de React en `AgentConversation` para que `UserMessage` no repita su animación de entrada al recibir el UUID persistido del Worker.

## Criterios de aceptación

- [x] En `packages/chatbot/lib/features/code/hooks/use-coding-agent.ts`:
  - Tanto envío normal como Message Edit añaden el mensaje optimista con `id: \`optimistic-${crypto.randomUUID()}\`` (deja de reutilizar `branchFromMessageId`).
  - Mantener un mapa efímero por sesión `renderKeyByMessageId` (reseteado al cambiar `sessionId`) y `pendingOptimisticIdRef`.
  - Al recibir `MESSAGES_SNAPSHOT` (`onMessagesSnapshotEvent`), si existe `pendingOptimisticIdRef.current` y el último mensaje del snapshot es `role === "user"`, asociar `lastUserMessage.id → pendingOptimisticId` y limpiar `pendingOptimisticIdRef.current`.
  - Limpiar `pendingOptimisticIdRef.current` también en `onRunFailed`, en el `catch` de `sendMessage`, en `loadSnapshot()` y al cambiar `sessionId`, para evitar asociaciones cruzadas si un envío falla o se cambia de pestaña antes de `RUN_STARTED`.
- [x] Propagar la `key` estable hasta `packages/chatbot/components/code/agent-conversation.tsx` (p. ej. como prop `renderKeyByMessageId` pasando por `agent-code-chat.tsx` o como `renderKey?: string` opcional en `AgentItem` / `ConversationBlock`):
  - `<div key={...}>` usa la `renderKey` estable mientras `AgentMessage` sigue recibiendo el `message.id` persistido (su `areEqual` actualiza `onEditUserMessage` al UUID real del Worker sin remontar `<motion.div>` en `UserMessage`).
- [x] Actualizar tests y mocks en `packages/chatbot/tests/` que asumían reutilización de `branchFromMessageId` (ADR 0015) o ids sintéticos `u-`/`a-`/`tool-result-` en este flujo.
- [x] Añadir tests unitarios de render optimista y reconciliación cubriendo:
  - envío normal (`optimistic-...` → UUID del Worker tras `MESSAGES_SNAPSHOT`, `key` de React estable sin remontar la burbuja y callback `onEdit` actualizado al id real),
  - Message Edit (no reutiliza `branchFromMessageId`, recibe UUID nuevo, mantiene `key` estable),
  - limpieza de `pendingOptimisticIdRef` ante error de envío, `loadSnapshot()` y cambio de `sessionId`.
- [x] `pnpm verify:fast` en verde.

## Fuera de alcance

- Cambios en `PendingQueues`, `sendPrompt`, `followUp` o `steer` (superficie de protocolo cero para identidad).
- Retirada de `localStorage` para `turn-files` e hidratación desde `SessionSnapshot` (ticket 06).
