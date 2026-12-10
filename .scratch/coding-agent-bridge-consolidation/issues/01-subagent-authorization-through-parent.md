# 01: Autorizar los Subagents a través de su sesión padre

**What to build:** hoy `loadCodingAgentSnapshot` (`session-bootstrap.ts:79-103`),
`connect/route.ts:82-93` y `getSubagentSessionAction` (`actions.ts:212`) reenvían al worker el
`parentSessionId` que envía el cliente sin comprobar nada: el worker solo verifica que la sesión
pedida sea hija de ese padre. Cualquier usuario autenticado que conozca ambos identificadores
puede leer la transcripción de un Subagent ajeno.

Nueva regla, en un único sitio: una sesión sin fila en DB solo se sirve si el `parentSessionId`
pertenece al usuario que llama, y en ese caso `project` se toma de la fila del padre.

Esta ruta y `/connect` forman parte del reenganche (ver «Zona protegida» en `spec.md`). El
cliente sigue enviando exactamente lo mismo; el servidor simplemente deja de usar el `project`
que recibe. `use-coding-agent.ts` no se modifica.

- [x] Función de autorización con tres resultados: dueño, Subagent de padre propio, no encontrada.
- [x] `/snapshot`, `/connect` y `getSubagentSessionAction` la usan; ningún otro sitio consulta
      `getSession` para autorizar.
- [x] Antes de cambiar nada: pruebas de caracterización de la rama de Subagent en `/snapshot` y
      `/connect` con el comportamiento actual, para fijar el contrato.
- [x] `project` del Subagent sale de la fila del padre; se ignora el del cliente.
- [x] Tests de ruta con `setupTestDb` (PGlite) y el worker sustituido en su seam HTTP (ADR 0013):
      dueño, padre ajeno, huérfano sin padre, y padre que existe pero no es dueño.
- [x] `pnpm verify:full` en verde, con `reconnect.spec.ts` y `worker-restart.spec.ts` sin cambios.

**Status:** cerrado — implementado, verificado (verify:full) y mergeado en main
