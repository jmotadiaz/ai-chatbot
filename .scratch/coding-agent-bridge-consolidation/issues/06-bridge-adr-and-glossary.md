# 06: ADR y glosario del Coding Agent Bridge

**What to build:** registrar las decisiones para que una revisión futura no vuelva a proponerlas.

- [x] Ampliar en `CONTEXT.md` la definición de **Coding Agent Bridge**: hoy la limita a
      "transporta eventos AG-UI: rutas de API y relay de stream". Propuesta: la mitad servidora
      del Coding Agent Client, que autoriza el acceso a las Coding Agent Sessions y sus
      Subagents, las persiste y transporta los eventos AG-UI entre el Worker y la UI.
- [x] ADR corto en inglés: el Bridge es el único guardián de propiedad de sesiones; un Subagent se
      autoriza a través de su sesión padre; los datos de apertura de una sesión se resuelven en el
      servidor y el cliente solo repite los que quedaron sin resolver.

Requiere el sign-off del operador antes del merge.

**Blocked by:** 04

**Status:** cerrado — redactado por el agente, firmado por el operador, mergeado en main
