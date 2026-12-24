# 05: ADR del store headless y composer compartido, y glosario

**What to build:** la decisión arquitectónica queda registrada para que futuras revisiones no
repropongan la anatomía anterior (hook monolítico + composer clonado).

- [ ] ADR en `docs/adr/` (siguiente número libre): el estado de la Coding Agent Session en el
      cliente vive en un store libre de framework tras un adaptador React fino (mismo patrón que
      `FileBrowserStore`); el composer es un módulo compartido controlado y la lógica de sesión
      (Message Edit, Pending Message, Steering) queda fuera de él, en el padre. Referenciar
      ADR 0007, 0013, 0015 y 0018 sin reabrirlos.
- [ ] `CONTEXT.md`: precisar la definición de **Coding Agent Client** (línea ~194) — el session
      store es la pieza que posee stream/cursor/reconexión/colas; sin alias nuevos en español.
- [ ] Si el ticket 03 cambió `actions.ts`, la nota del ADR recoge por qué la lectura de Subagent
      es ruta BFF y no server action.

**Blocked by:** 01, 02, 03

**Status:** ready-for-agent
