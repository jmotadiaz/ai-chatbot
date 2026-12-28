# 01: Extraer el Coding Agent Session Store headless tras el hook actual

**What to build:** `useCodingAgent` pasa a ser un adaptador React fino sobre un módulo
`CodingAgentSessionStore` libre de framework, sin cambiar la interfaz del hook ni ningún
comportamiento observable (zona de reenganche de la spec).

- [x] `createCodingAgentSessionStore(args, deps?)` en `lib/features/code/coding-agent-session-store/`
      (D1) con interfaz externa estrecha (`subscribe`/`getSnapshot`/`getServerSnapshot`,
      `start() → stop()`, `setTurnConfig`, 5 comandos) y tres piezas internas sin exports públicos:
      - El contenedor del estado y wiring en el módulo principal: separa explícitamente
        `PublicSnapshot` (siembra SSR, copia defensiva de mensajes, batching rAF) de
        `ControlState` interno (`cursor`, `pendingTerminalCursor`, `shouldReconnect`,
        `pendingOptimisticId`) y `TurnConfig` viva (sembrada en `args`, D2). El wiring de la
        suscripción AG-UI conserva supresión del START duplicado, filtrado del RUN_ERROR de abort
        local y trazas de cliente, y llama a `emit()` **solo cuando hay `snapshotPatch`**.
      - `agent-event-reducer.ts` puro: `(event, snapshot, control) → { snapshotPatch?,
        controlPatch?, defer? }` (status, tool timings/errors, turn-files, colas, cursor y cursor
        terminal retenido, binding del id optimista y `renderKey`, poda de turn-files). Un evento
        solo de control (p. ej. cursor) devuelve únicamente `controlPatch` (0 re-renders). Absorbe
        `statusFromEvent`/`cursorFromEvent`.
      - `session-lifecycle.ts`: `start()` devuelve `stop()`, idempotente y **reentrante**
        (`start → stop → start` sobre la misma instancia para React StrictMode), gobernando
        connect con reintentos/backoff, `loadSnapshot` y recuperación tras reset 409,
        `ensureConnected`/`cutStream`, los 7 listeners de página y la suscripción al agente
        (nunca abierta en SSR). Publica cambios vía callbacks de `snapshotPatch`/`controlPatch`.
      Dependencias inyectables con defaults de producción: transporte (por defecto crea el
      `ConnectableHttpAgent` actual), `fetch`, targets de listeners, scheduler rAF.
- [x] Los comandos viven en el módulo principal (`sendMessage` con dualidad mid-turn y Message
      Edit optimista, `enqueueFollowUp`, `clearQueue`, `promoteToSteering`, `cancel`) leyendo
      `PublicSnapshot`, `ControlState` y `TurnConfig` vivos (`args` iniciales + `setTurnConfig`,
      D2) en vez de closures de React.
- [x] `useCodingAgent` conserva `UseCodingAgentResult` intacta: `useSyncExternalStore` sobre el
      store + `useEffect` (`const stop = store.start(); return stop`) + `groupItems` memoizado.
      `AgentCodeChat` y `SubagentSessionView` no se modifican.
- [x] Tests: las suites de caracterización pasan sin cambiar aserciones
      (`use-coding-agent.{guards,lifecycle,rehydration,ssr,ssr-seed,optimistic-reconciliation}`,
      `message-edit-hook`, `connectable-http-agent`, `agent-code-chat-rehydration`); nuevos tests
      unitarios del store en entorno node con transporte falso (cursor/409/reintentos, binding
      optimista, corte al ocultar, ciclo reentrante `start → stop → start`, 0 emisiones en eventos
      solo de cursor) sin React ni jsdom, más tests puros del reducer evento→patch con eventos
      sintéticos.
- [x] `pnpm verify:full` verde antes del merge (mueve código de reenganche), incluidos los E2E
      `reconnect.spec.ts` y `worker-restart.spec.ts`.

**Blocked by:** ninguno

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)
