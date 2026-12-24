# 01: Extraer el Coding Agent Session Store headless tras el hook actual

**What to build:** `useCodingAgent` pasa a ser un adaptador React fino sobre un módulo
`CodingAgentSessionStore` libre de framework, sin cambiar la interfaz del hook ni ningún
comportamiento observable (zona de reenganche de la spec).

- [ ] `createCodingAgentSessionStore(args, deps?)` en `lib/features/code/coding-agent-session-store/`
      (D1) con interfaz externa estrecha (subscribe/getSnapshot/getServerSnapshot, start/dispose,
      setTurnConfig, 5 comandos) y tres piezas internas sin exports públicos:
      - El contenedor del snapshot en el módulo principal (siembra SSR, batching rAF, refs de
        cursor/terminal/reconexión/id optimista) y el wiring de la suscripción AG-UI (supresión
        del START duplicado, filtrado del RUN_ERROR de abort local, trazas de cliente).
      - `agent-event-reducer.ts` puro: evento + snapshot → patch (status, tool timings/errors,
        turn-files, colas, cursor y cursor terminal retenido, binding del id optimista y
        `renderKey`, poda de turn-files). Absorbe `statusFromEvent`/`cursorFromEvent`.
      - `session-lifecycle.ts`: connect con reintentos/backoff, `loadSnapshot` y recuperación
        tras reset 409, `ensureConnected`/`cutStream` y los 7 listeners de página, publicando
        patches vía callback.
      Dependencias inyectables con defaults de producción: transporte (por defecto crea el
      `ConnectableHttpAgent` actual), `fetch`, targets de listeners, scheduler rAF.
- [ ] Los comandos viven en el módulo principal (`sendMessage` con dualidad mid-turn y Message
      Edit optimista, `enqueueFollowUp`, `clearQueue`, `promoteToSteering`, `cancel`) leyendo
      `getSnapshot()` y la turn config viva (`setTurnConfig`, D2) en vez de closures de React.
- [ ] `useCodingAgent` conserva `UseCodingAgentResult` intacta: `useSyncExternalStore` sobre el
      store + `groupItems` memoizado. `AgentCodeChat` y `SubagentSessionView` no se modifican.
- [ ] Tests: las suites de caracterización pasan sin cambiar aserciones
      (`use-coding-agent.{guards,lifecycle,rehydration,ssr,ssr-seed,optimistic-reconciliation}`,
      `connectable-http-agent`, `agent-code-chat-rehydration`); nuevos tests unitarios del store
      en entorno node con transporte falso (cursor/409/reintentos, binding optimista, corte al
      ocultar) sin React ni jsdom, más tests puros del reducer evento→patch con eventos
      sintéticos.
- [ ] `pnpm verify:full` verde antes del merge (mueve código de reenganche), incluidos los E2E
      `reconnect.spec.ts` y `worker-restart.spec.ts`.

**Blocked by:** ninguno

**Status:** ready-for-agent
