# 05: Borrar las rutas muertas y la rama por Environment

**What to build:** código sin consumidor en el producto.

- [x] Borrar `api/agent/code/projects/route.ts`: el sidebar usa `getCodingAgentProjects`.
- [x] Borrar `api/agent/code/[project]/sessions/route.ts` (GET y POST): el sidebar usa las
      server actions de listado y creación.
- [x] Borrar la server action `getCodingAgentSession` (`actions.ts:204`), sin llamadores.
- [x] Sustituir la sonda `GET …/status` de `reconnect.spec.ts` y `worker-restart.spec.ts` por
      `snapshot.running` y borrar la ruta (D4, aprobada).
- [x] Borrar la rama `config.environment() === "test"` de `getCodingAgentProjects` y crear
      `coding-agent-projects/ai-chatbot` desde el setup del Test Environment (D5, aprobada).
- [x] Autenticar `trace/route.ts` y validar `runId` y el cuerpo antes de escribir en disco.

**Blocked by:** 04 (las rutas de metadatos se borran allí)

**Status:** cerrado — implementado, verificado (verify:full) y mergeado en main
