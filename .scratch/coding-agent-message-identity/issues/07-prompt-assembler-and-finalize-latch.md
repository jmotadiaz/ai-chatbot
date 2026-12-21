# 07 · Extraer `PromptAssembler` puro y corregir el latch de `finalizeTurn`

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`
Blocked by: 06

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §1, §2.4, §9.3, §9 (orden de ejecución paso 3).

## Qué construir

Cerrar los dos problemas restantes de `TurnRunner` / `TurnCollector` señalados en la oportunidad 6: extraer la expansión de comandos `/skill:` y adjuntos a un módulo puro testeable sin disco (`PromptAssembler`), y convertir `finalizeStarted` en un latch real para impedir que un error en `finalizeTurn` permita emitir un segundo evento terminal en `SessionEventLog`.

## Criterios de aceptación

- [x] **Nuevo módulo puro `PromptAssembler`** (p. ej. `packages/coding-agent/src/runtime/prompt-assembler.ts` o `src/session/prompt-assembler.ts`):
  - Extrae `expandLeadingSkillCommands`, `prepareClientPrompt` y tipos asociados (`PreparedPrompt`, `PiImage`) fuera de `src/session/turn-collector.ts`.
  - Recibe las skills disponibles y un lector de ficheros inyectable (`readSkillFile: (path: string) => string = (p) => readFileSync(p, "utf8")`) para que la transformación sea pura y testeable sin crear ficheros en disco.
  - Mantiene intacta la semántica actual de expansión de múltiples `/skill:` iniciales, strip de frontmatter, inlining de adjuntos, imágenes y preservación de `clientPromptText`.
- [x] **Latch real en `finalizeTurn` (`src/session/turn-collector.ts`):**
  - Eliminar `finalizeStarted = false;` del bloque `catch` de `finalizeTurn`.
  - Garantizar que aunque fallen `captureGitFileState`, `diffTurnFiles` o `appendCustomEntry("turn_files", ...)`, se registra el warning `session.turn_files_failed`, se emite el único evento terminal (`terminalEvent`) y ninguna llamada concurrente o posterior puede añadir un segundo terminal al `SessionEventLog`.
- [x] **Tests unitarios:**
  - Tests puros de `PromptAssembler` (sin I/O de disco): texto plano, múltiples `/skill:`, skill desconocida, adjuntos + imágenes, solo imagen (`" "`), `clientPromptText` preservado.
  - Test de regresión del latch de `finalizeTurn`: simular fallo en el bloque `try` de `finalizeTurn` junto con una segunda invocación concurrente/fallback y verificar que en `SessionEventLog` aparece **exactamente un** evento terminal.
- [x] `pnpm --filter coding-agent test:unit` y `pnpm verify:fast` en verde.

## Fuera de alcance

- Cambios en identidad de mensajes, proyector o `turn-files` (ya cerrados en tickets 02–06).
- Redacción de ADR 0019 y actualización de documentación (ticket 08).
