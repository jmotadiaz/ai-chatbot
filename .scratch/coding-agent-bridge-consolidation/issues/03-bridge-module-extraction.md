# 03: Extraer el módulo Coding Agent Bridge

**What to build:** refactor sin cambio de comportamiento. `use-coding-agent.ts` y
`ConnectableHttpAgent` no se tocan, y el contrato de `/connect` y `/snapshot` se conserva (ver
«Zona protegida» en `spec.md`). Las 21 rutas y `actions.ts` dejan de
resolver por su cuenta el acceso, el cliente del worker y los datos de sesión, y pasan a llamar
al módulo `packages/chatbot/lib/features/code/bridge/`.

- [x] `authorizeSession({ userId, sessionId, parentSessionId? })`: el guardián del ticket 01,
      usado por las 13 rutas con sesión (run, connect, snapshot, modelo, razonamiento, skills,
      prompts, resolver prompt, estado, cancelar y las tres de cola).
- [x] Una función abre el `WorkerClient` con la URL configurada; desaparecen las 15
      construcciones `new WorkerClient(config.codingAgentWorkerUrl())`.
- [x] Un lector por dato — modelo (con la reconciliación del catálogo), nivel de razonamiento,
      skills, prompts con sesiones, snapshot — compartido por el render del servidor y por la
      ruta correspondiente. `loadCodingAgentSnapshot` es el modelo a seguir.
- [x] `resolveRunRequest`: nivel de razonamiento efectivo y modelo aceptado por el catálogo en un
      solo sitio (hoy en `route.ts`, `actions.ts`, la ruta de modelo y el bootstrap).
- [x] `labelFromFirstPrompt` en un solo sitio (`route.ts:184-199` y `actions.ts:172-179`).
- [x] El adaptador `withAuth` entrega `params` a los handlers; se borran los 11 parsers de
      `url.pathname.split("/")`.
- [x] `handleQueuePost` admite también `cancel`; las cuatro rutas quedan en una línea cada una.
- [x] Las rutas que hoy se prueban con `vi.mock("@/lib/features/code/session-store")` pasan a
      `setupTestDb`. Las pruebas de ruta existentes siguen pasando sin cambiar sus aserciones.
- [x] `pnpm verify:full` en verde antes del merge.

**Blocked by:** 01

**Status:** cerrado — implementado, verificado (verify:full) y mergeado en main
