# 01: Fix de los IDs invertidos de `jsonResponse` en el worker

**What to build:** el RPC del worker responde cada error con el `id` de la request que lo causó
(hoy una validación responde `id: 0` e incorrelaciona), y los parse errors usan `id: null` según
la spec JSON-RPC 2.0. Sin ningún otro cambio de comportamiento.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] `packages/coding-agent/src/transports/http.ts:249-252`: la validación de
  `branchFromMessageId` llama `jsonResponse(id, 0, …)` con los dos primeros argumentos
  invertidos (`id` cae en el slot de `result`, la respuesta sale con `id: 0`). Corregir a
  `jsonResponse(null, id, …)`, como el resto de call-sites.
- [ ] Los dos parse errors (`-32700`) responden hoy `jsonResponse(null, 0, …)`; cambiar a `id: null`
  (JSON-RPC 2.0: id null cuando no puede determinarse). Ajustar la firma/firma-tipada de
  `jsonResponse` si hace falta que `id` acepte `number | null`.
- [ ] Audit rápido de todos los call-sites de `jsonResponse` para descartar otras inversiones.
- [ ] Test(s) en `packages/coding-agent/tests/unit/rpc/` que fijen el contrato: un error de
  validación de `sendPrompt` responde con el `id` de la request; un parse error responde
  `id: null`.
- [ ] `pnpm --filter coding-agent test:unit tests/unit/rpc/` en verde y `pnpm verify:fast` en verde.
