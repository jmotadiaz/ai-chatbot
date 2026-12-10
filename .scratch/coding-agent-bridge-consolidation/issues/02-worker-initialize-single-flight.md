# 02: Single-flight de `initializeSession` en el Coding Agent Worker

**What to build:** `SessionRegistry.resolveSessionEntry`
(`packages/coding-agent/src/session/session-registry.ts:165-229`) busca la sesión, espera la
carga desde disco y crea el runtime sin volver a comprobar el registro. Dos llamadas
`initializeSession` concurrentes para una sesión fría crean dos runtimes de Pi; el segundo
sobrescribe al primero en el mapa y el perdedor nunca se libera.

El Bridge deja de provocar la carrera en el ticket 04, pero la causa raíz está aquí: la ruta de
run y `connect` también inicializan la misma sesión casi a la vez.

- [x] Mapa de inicializaciones en curso por `sessionId` en `SessionRegistry`; una segunda
      llamada espera el resultado de la primera.
- [x] Si aun así se crea un runtime perdedor, liberarlo en vez de abandonarlo.
- [x] Sin cambio de semántica en el fallo: si la inicialización falla, todas las llamadas en
      espera reciben el mismo error, y ninguna queda retenida en el mapa. `connectToSession` sobre
      una sesión inexistente sigue cerrando un stream `200` vacío (ADR 0016).
- [x] `pnpm verify:full` en verde, con `worker-restart.spec.ts` y `reconnect.spec.ts` sin cambios.
- [x] Test en el paquete `coding-agent`: dos `initializeSession` concurrentes sobre una sesión
      nueva registran una sola entrada y crean un solo runtime.

Afecta al worker de Producción (`:3015`): su despliegue necesita aprobación del operador.

**Status:** cerrado — implementado, verificado (verify:full) y mergeado en main
