# 01 · Upgrade de `@earendil-works/pi-coding-agent` a `1.10.0`

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity`

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §3 (F8, F9), §5 (L8, L9), §7, §9 (orden de ejecución paso 1), §11.

## Qué construir

Actualizar `@earendil-works/pi-coding-agent` de `^0.85.1` a `1.10.0` como paso preparatorio aislado, sin introducir todavía cambios de identidad de mensajes ni de `turn-files`.

Pi `1.10.0` aporta las garantías sobre las que descansa el resto de la oportunidad 6:
- flush a disco en el primer mensaje `user` (`#10000`) y rollback en memoria si falla el I/O en `_appendEntry`,
- `navigateTree` corregido cuando el destino es un mensaje `user` en la hoja (permite eliminar el workaround manual en `turn-runner.ts`),
- `turn_end` con `messageEntryId` y `toolResultEntryIds`.

## Criterios de aceptación

- [x] Actualizar `@earendil-works/pi-coding-agent` a `1.10.0` en `packages/coding-agent/package.json` y refrescar `pnpm-lock.yaml`.
- [x] Absorber cambios de firmas en `packages/coding-agent/src/`:
  - comprobar el retorno `QueuedInputDisposition` de `session.steer()` / `session.followUp()` en `src/session/turn-runner.ts` (en lugar de ignorarlo; mapear disposiciones rechazadas/no encoladas de forma explícita y coherente con los códigos de `protocol.ts`),
  - adaptar cualquier uso/mock de `preflightResult` (`PromptDisposition`) si aparece en código o tests,
  - ignorar limpiamente `role: "system"` en `src/agui/agui-messages.ts` (y evitar tratarlo como anomalía).
- [x] Eliminar el workaround manual de `navigateTree` en hoja de `src/session/turn-runner.ts` (`if (manager.getLeafId() === target.entryId) ...`) delegando directamente en `session.navigateTree(target.entryId, { summarize: false })`.
- [x] Añadir/verificar tests de `message-edit.test.ts` (con Pi real / `SessionManager` real) cubriendo `navigateTree` en hoja para **ambos** casos:
  - mensaje `user` en la hoja con padre (`parentId !== null`),
  - primer mensaje `user` de la sesión en la hoja (`parentId === null`, que antes invocaba `resetLeaf()`).
- [x] Verificar que las 5 extensiones first-party (`artifacts`, `codegraph`, `commit-attribution`, `rtk`, `subagent`) y los paquetes Pi externos (`additionalExtensionPaths` / `scripts/install-packages.ts`) cargan y compilan sin errores tras el salto `0.85.1` → `1.10.0`.
- [x] Ejecutar `pnpm build:verify` y `pnpm verify:full` en verde antes de cerrar el ticket.

## Fuera de alcance

- `attachMessageIdentityGate`, `SessionMessageIdentity` y extensión de identidad (ticket 02).
- Cambios en `PiToAguiTranslator`, `TurnCollector`, `BranchTranscriptProjector` o `turn-files` (tickets 03–07).
- Cambios en protocolo o cliente (`packages/chatbot`).
