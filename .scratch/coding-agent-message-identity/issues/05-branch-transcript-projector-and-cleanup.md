# 05 · `BranchTranscriptProjector` único y limpieza (`IdDeduper`, `hydrateState`, `UnknownAguiEvent`)

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`
Blocked by: 03

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §1, §4 (R2), §5 (L8, L10), §9.1, §9.4, §10, §11.

## Qué construir

Colapsar las lecturas divergentes de la rama activa (`agui-messages.ts` y `message-edit-target.ts`) en un único `BranchTranscriptProjector` en `packages/coding-agent/src/agui/` que proyecte mensajes AG-UI, destinos de Message Edit y `turn-files` leyendo únicamente ids persistidos (sin `IdDeduper` ni derivación por timestamps), y retirar el código muerto (`hydrateState`, `UnknownAguiEvent`, helpers de derivación).

## Criterios de aceptación

- [x] **Nuevo módulo `src/agui/branch-transcript-projector.ts`** dueño único de la lectura de `sessionManager.getBranch()` (orden raíz → hoja; corregir el comentario erróneo `leaf -> root`):
  - Usa exclusivamente `readPersistedMessageId(entry)` (`messageId ?? clientMessageId ?? entry.id`).
  - `projectBranchTranscript(session)` recorre `getBranch()` **una sola vez** y devuelve:
    - `messages`: mensajes AG-UI con sus ids persistidos (`reasoning` como `reasoningMessageId(assistantId)`, ignorando `role: "system"`, `compaction`, etc.),
    - `userEntriesById`: mapa `messageId → { entryId, parentId }`,
    - `turnFiles`: `Record<string, TurnChangedFile[]>` proyectado desde entradas `custom` (`customType: "turn_files"`) presentes en la rama activa.
  - `findUserEntryById(manager, messageId)` en el mismo módulo, compartiendo `readPersistedMessageId(entry)`, para que `rewindForMessageEdit` resuelva el destino sin codificar adjuntos en base64 innecesariamente.
- [x] Cablear `SessionQueries.getSessionMessages` / `getSessionSnapshot`, `TurnCollector` (`snapshotMessages`) y `TurnRunner.rewindForMessageEdit` al proyector único.
- [x] **Borrado / limpieza (criterio de éxito):**
  - Eliminar `src/session/message-edit-target.ts` (absorbido por `BranchTranscriptProjector`).
  - Eliminar `IdDeduper`, `userMessageId`, `assistantMessageId` y `toolResultMessageId` de `src/agui/message-ids.ts` (solo sobrevive `reasoningMessageId(assistantId)`).
  - Eliminar `hydrateState` de `src/agui/pi-to-agui-translator.ts` y sus tests obsoletos.
  - Eliminar `UnknownAguiEvent` de `src/agui/agui-event.ts` (`export type AguiEvent = KnownAguiEvent;`), logrando exhaustividad estricta en helpers y consumidores.
- [x] **Tests unitarios:**
  - **Compatibilidad histórica:** cargar un JSONL antiguo sin `messageId` (con y sin `clientMessageId`, incluyendo duplicados históricos de `clientMessageId` de Message Edits previos) y verificar lectura estable `clientMessageId ?? entry.id` sin regeneración.
  - Entradas `role: "system"` ignoradas limpiamente; `custom("turn_files")` proyectadas en `turnFiles` y descartadas cuando quedan en una rama abandonada tras `navigateTree`.
  - Compactación: `projectBranchTranscript` y `findUserEntryById` conservan mensajes y `turn_files` anteriores a `compaction` en la rama activa.
  - Exhaustividad estricta de `KnownAguiEvent` en `tests/unit/agui-event.test.ts`.
  - Actualizar tests que importaban `message-edit-target`, `IdDeduper` o ids sintéticos (`reasoning-text-collision.test.ts`, `agui-messages.test.ts`, `message-edit.test.ts`, etc.).
- [x] `pnpm verify:fast` en verde.

## Fuera de alcance

- Escritura de `custom("turn_files")` en `finalizeTurn`, ampliación del contrato `SessionSnapshot` / `FILES_CHANGED_EVENT` y retirada de `localStorage` en chatbot (ticket 06).
- Extracción de `PromptAssembler` y latch de `finalizeTurn` (ticket 07).
