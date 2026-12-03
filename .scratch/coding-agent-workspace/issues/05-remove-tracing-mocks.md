# 05 · Retirar los mocks vacíos de tracing

Status: ready-for-agent
Blocked by: (none — se ejecuta primero, antes que el 01)

> Paso previo mecánico del effort. La spec (`.scratch/coding-agent-workspace/spec.md`,
> §Solution punto sobre deletions y §Decisiones del grilling) ordena retirarlos
> primero para que los issues 01–03 no mezclen el borrado de mocks con cambios
> de comportamiento.

## Evidencia

Hay 23 archivos de test bajo `packages/coding-agent/tests/unit/` con un bloque
`vi.mock("tracing")` (o variante de ruta) que solo sustituye a `getTraceLogger`
con un stub vacío. **Ningún test afirma sobre esos mocks**: el tracing está
apagado en el Entorno test, así que el stub y la ausencia de stub son
equivalentes. La lista verificada el 2026-12-04:

```
rpc/http-transport-cancel.test.ts        rpc/http-transport-stream-error.test.ts
rpc/http-transport-parse.test.ts         rpc/http-transport-connect.test.ts
rpc/http-transport-ids.test.ts           rpc/http-transport-steer.test.ts
rpc/http-transport-followup.test.ts      turn-runner.test.ts
artifacts/artifacts-extension.test.ts    artifacts/artifacts-server.test.ts
sessions/message-edit.test.ts            sessions/session-manager-available-models.test.ts
sessions/session-manager-thinking-level-reload.test.ts
sessions/session-manager-subagent.test.ts
sessions/session-file-lookup-disk.test.ts
sessions/model-unknown-fail-fast.test.ts sessions/session-queries.test.ts
sessions/session-registry.test.ts        extensions/subagent-extension.test.ts
subagent-collector.test.ts               conformance/rpc-conformance.test.ts
runtime/gateway-catalog-refresh.test.ts
trace-redaction.test.ts   ← este NO se toca
```

`trace-redaction.test.ts` conserva su simulación porque prueba el propio
tracing (redacción de trazas); es la excepción de las 23.

## Tarea

1. Eliminar el bloque `vi.mock("tracing")` (y su import de `vi` si queda
   huérfano) en los 22 archivos listados arriba. No cambiar nada más: ni
   assertions, ni setup, ni fixtures. Si un mock sustituye algo más además de
   `getTraceLogger`, parar y reportar en vez de borrar (la spec dice que los 23
   solo sustituyen a `getTraceLogger`; verificarlo al tocar cada archivo).
2. Si algún archivo queda sin ninguna referencia a `tracing`, retirar también
   el import muerto.

## Deletions (criterio de éxito)

- 22 bloques `vi.mock("tracing")` eliminados.
- `trace-redaction.test.ts` intacto.

## Verificación

`pnpm --filter coding-agent test:unit` en verde, sin cambios de comportamiento
(mismos tests, mismos asserts). No hace falta `verify:fast` completo para este
paso mecánico, pero sí al cerrar el issue 01 (siguiente en la cadena).

## Out of scope

- Todo lo demás. Nada de `src/` cambia en este issue.
