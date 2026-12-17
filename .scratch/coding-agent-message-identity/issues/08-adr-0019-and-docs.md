# 08 · ADR 0019, actualización de ADR 0015 / `AGENTS.md` y verificación completa

**Status:** cerrado — implementado y mergeado en `feat/coding-agent-message-identity` (pendiente sign-off de ADR 0019 antes del merge a `main`)
Blocked by: 07

Fuente: `.scratch/coding-agent-message-identity/spec.md` — §9 (orden de ejecución paso 3), §10, §11.

## Qué construir

Registrar las decisiones arquitectónicas de la oportunidad 6 para que revisiones futuras no vuelvan a proponer derivación de ids ni `turn-files` en `localStorage`, alinear la documentación operativa del paquete `coding-agent` y cerrar la rama con verificación completa del monorepo.

## Criterios de aceptación

- [x] **Nuevo ADR en inglés:** `docs/adr/0019-coding-agent-message-identity-and-session-turn-files.md` cubriendo:
  - La sesión de Pi (árbol JSONL) como DB append-only de mensajes con PK opaca e inmutable (`messageId`) autogenerada exclusivamente en el Worker (`NOT NULL UNIQUE` en `attachMessageIdentityGate` + `SessionMessageIdentity` + extensión first-party de identidad en `makeCreateRuntime`).
  - Coherencia vivo ↔ persistido (R1) y lectura pura sin regeneración ni `IdDeduper` (`BranchTranscriptProjector`, fallback histórico `messageId ?? clientMessageId ?? entry.id`, R2).
  - Reconciliación optimista local en cliente (`optimistic-<uuid>` + `renderKeyByMessageId`) sin ampliar el protocolo de envío ni reutilizar `branchFromMessageId`.
  - Persistencia de `turn-files` como entradas `custom("turn_files")` en la rama activa de Pi + exposición en `SessionSnapshot`, retirando `localStorage` (con nota de la consecuencia aceptada para Turns históricos previos al despliegue).
- [x] **Actualizar `docs/adr/0015-message-edit-rewinds-coding-agent-session.md`:** añadir nota de actualización (sin reescribir la historia) señalando que desde ADR 0019 el mensaje editado recibe siempre una nueva PK `messageId` en lugar de reutilizar `branchFromMessageId`, la resolución usa `BranchTranscriptProjector` (`messageId ?? clientMessageId ?? entry.id`), y `turn-files` dejan de vivir en `localStorage`.
- [x] **Actualizar `packages/coding-agent/AGENTS.md`** (y `AGENTS.md` raíz si aplica):
  - Documentar la extensión first-party de identidad (`message-identity`, registrada en `makeCreateRuntime`), `attachMessageIdentityGate`, `SessionMessageIdentity`, `BranchTranscriptProjector`, `PromptAssembler` y la persistencia de `turn-files` en sesión.
  - Retirar referencias obsoletas a `IdDeduper`, `message-edit-target.ts`, `hydrateState` o `UnknownAguiEvent`.
- [x] **Verificación final del monorepo:**
  - `pnpm build:verify` en verde.
  - `pnpm verify:full` en verde (lint, type-check, unit, infra, Playwright E2E y verificación de bundle cliente).

Requiere el sign-off del operador sobre ADR 0019 antes del merge a `main`.

## Fuera de alcance

- Nuevos cambios funcionales en código (todos los tickets funcionales 01–07 deben estar cerrados antes de este ticket).
