# 03 · Collector de Turn unificado (padre/Subagent)

Status: ready-for-agent
Blocked by: 01

Fuente: `.scratch/coding-agent-workspace/spec.md` — §Problem Statement 3
(bullet de `subagent-collector.ts`), §Solution punto 3, §Decisiones del
grilling (collector de Subagents).

## Evidencia

`src/subagent/subagent-collector.ts` es una copia clonada del collector de
Turn que pierde eventos (`RUN_ERROR`, `MESSAGES_SNAPSHOT`) y la configuración.
Hoy el log de un Subagent queda **sin cierre de error** si `session.prompt`
lanza.

## Tarea

1. El collector de Turn padre y el de Subagent pasan a ser **el mismo módulo
   instanciado por turno** — sin copias clonadas. La configuración que hoy
   pierde la copia viaja con la instancia.
2. **`RUN_ERROR` en ambos**: el collector unificado emite `RUN_ERROR` también
   en la ejecución de Subagents, de modo que un `session.prompt` que lance
   cierre el log del Subagent con error.
3. **`MESSAGES_SNAPSHOT` desactivado para Subagents** mediante una **opción
   explícita del collector** (p. ej. `emitMessagesSnapshot: false`): la vista
   dedicada arranca desde `getSessionSnapshot` y la instantánea sería
   redundante. No es un `if (isSubagent)` disperso — es una opción del
   collector que el caller fija al instanciarlo.

## Deletions (criterio de éxito)

- `src/subagent/subagent-collector.ts` — un collector, no dos.

## Verificación

- `pnpm --filter coding-agent test:unit` (incluye
  `tests/unit/subagent-collector.test.ts`, que migra al collector unificado,
  y un caso nuevo: Subagent que lanza → `RUN_ERROR`).
- `pnpm verify:fast` al cerrar el issue.

## Out of scope

- Cambios en el registro de extensiones (issue 02). Si ambos issues tocan las
   mismas líneas de `runSubagent`, el merge lo resuelve con 02 ya aplicado.
- El seam `SessionEventLog`/replay y el módulo de eventos AG-UI (effort
  `coding-agent-deepening`).
