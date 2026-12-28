# 05: ADR del store headless y composer compartido, y glosario

**What to build:** la decisión arquitectónica queda registrada para que futuras revisiones no
repropongan la anatomía anterior (hook monolítico + composer clonado).

- [x] ADR en `docs/adr/` (siguiente número libre): el estado de la Coding Agent Session en el
      cliente vive en un store libre de framework tras un adaptador React fino (mismo patrón que
      `FileBrowserStore`), separando `PublicSnapshot` de `ControlState`, con ciclo de vida
      reentrante `start() → stop()` y modo `readonly` con overloads de TypeScript; el composer es
      un módulo compartido controlado y la lógica de sesión (Message Edit, Pending Message,
      Steering) queda fuera de él, en el padre; la lectura de Subagent es una ruta BFF del Bridge
      (`GET /api/agent/code/sessions/[sessionId]/subagent`) y no una server action, evitando
      arrastrar `"use server"` al árbol cliente. Referenciar ADR 0007, 0013, 0015, 0018 y 0019
      sin reabrirlos.
- [x] `CONTEXT.md`: precisar la definición de **Coding Agent UI** / **Coding Agent Client**
      (líneas ~194–200) — el session store es la pieza framework-free que posee
      stream/cursor/reconexión/colas tras el adaptador React; sin alias nuevos en español.

**Blocked by:** 01, 02, 03

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)
