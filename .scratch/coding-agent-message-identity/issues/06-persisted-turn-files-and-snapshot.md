# 06 · Persistir `turn-files` en la sesión de Pi, exponerlos en `SessionSnapshot` y eliminar `localStorage`

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`
Blocked by: 04, 05

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §1, §8, §9.2, §10, §11.

## Qué construir

Mover los archivos modificados por Turn (`turn-files`) desde `localStorage` del navegador a entradas `custom` (`customType: "turn_files"`) dentro de la propia sesión de Pi, exponerlos en `SessionSnapshot` (serializables en JSON) y en `FILES_CHANGED_EVENT` con el mismo `assistantMessageId` ancla, e hidratarlos en el cliente (SSR y `loadSnapshot()`), eliminando por completo la persistencia y poda manual en `localStorage`.

## Criterios de aceptación

- [x] **Escritura y anclaje en Worker (`src/session/turn-collector.ts`):**
  - Regla de anclaje en `finalizeTurn`: seleccionar el **último mensaje `assistant` renderizable** (con texto no vacío, `thinking` o `toolCalls`) producido **en el Turn actual**. Nunca anclar a un `assistant` de un Turn anterior ni a un `assistant` vacío de error/aborto (que `buildConversationBlocks` no renderiza). Si el Turn no produjo ningún `assistant` renderizable, no persistir ni emitir `FILES_CHANGED_EVENT`.
  - Cuando hay archivos modificados y ancla válida, persistir `sessionManager.appendCustomEntry("turn_files", { runId, assistantMessageId, files })` y emitir `FILES_CHANGED_EVENT` con `{ runId, assistantMessageId, files }`.
  - Verificar explícitamente la interacción con `_handlePostAgentRun()` de Pi (auto-compactación y retry por overflow-compaction) para asegurar que `turn_files` sobrevive a compactación y que un overflow retry no cierra el Turn prematuramente.
- [x] **Contrato de wire retrocompatible:**
  - Añadir `turnFiles?: Record<string, TurnChangedFile[]>` (serializable en JSON — nunca `Map` — y opcional por compatibilidad de rollout igual que `pending?: PendingQueues`) en:
    - `SessionSnapshot` (`packages/coding-agent/src/session/session-queries.ts` y `src/workspace/coding-agent-workspace.ts`),
    - `WorkerSessionSnapshot` (`packages/coding-agent/src/client/worker-client.ts`),
    - `DEFAULT_SNAPSHOT` (`packages/coding-agent/src/testing/scenario.ts`),
    - proyección de trazas en `RPC_TRACE.getSessionSnapshot` (`packages/coding-agent/src/rpc-trace.ts`, solo conteos/tamaños, nunca paths si no corresponde),
    - `SessionSnapshot` en chatbot (`packages/chatbot/lib/features/code/types.ts`).
  - Añadir `assistantMessageId?: string` a `FilesChangedCustomEvent` (`packages/coding-agent/src/agui/agui-event.ts`) y leerlo en `filesChangedFromEvent` (`packages/chatbot/lib/features/code/turn-files.ts`, con fallback al último `assistant` durante el rollout).
- [x] **Cliente (`packages/chatbot/lib/features/code/hooks/use-coding-agent.ts` y `turn-files.ts`):**
  - Hidratar `turnFiles` desde `SessionSnapshot` tanto en el `seeded` de SSR como en `loadSnapshot()`.
  - En el handler en vivo de `FILES_CHANGED_EVENT`, anclar por `assistantMessageId` del evento (con fallback al último `assistant` si falta).
  - Podar en memoria `prev.turnFiles` al recibir `MESSAGES_SNAPSHOT` contra los ids sobrevivientes (evitando entradas huérfanas en memoria tras un Message Edit en vivo).
  - **Borrado (criterio de éxito):** eliminar `loadTurnFiles`, `persistTurnFiles`, `storageKey`, el `useEffect` de lectura de `localStorage` y `displaced.turnFiles` en `use-coding-agent.ts`.
- [x] **Barrido en `packages/chatbot`:** confirmar que ningún consumidor de producción depende de los prefijos retirados (`u-`, `a-`, `tool-result-`) ni de `localStorage` para `turn-files` (actualizar `tests/mocks/worker/profile.ts` y demás fixtures afectados).
- [x] **Tests:**
  - Compactación + Message Edit: `turn-files` sobreviven a compactación y desaparecen de `getBranch()` / `SessionSnapshot` al abandonar la rama en Message Edit.
  - Casos borde de anclaje: Turn con múltiples `assistant`, Turn con error tras editar archivos (ancla al último `assistant` renderizable, no al de error vacío), y Turn fallido sin `assistant` (no contamina el Turn anterior).
  - Turns desacoplados / recarga / hidratación SSR y `loadSnapshot()` muestran las tarjetas de `turn-files` sin `localStorage`.
  - Conformance RPC (`tests/unit/conformance/rpc-conformance.test.ts`) en verde con el campo `turnFiles`.
- [x] `pnpm verify:fast` en verde.

## Fuera de alcance

- Extracción de `PromptAssembler` y latch de `finalizeTurn` (ticket 07).
- ADR 0019 y actualización de documentación (ticket 08).
