# Spec: Store de sesión headless del Coding Agent Client y composer compartido

**Status:** implementada — tickets 01–05 y correcciones de code-review mergeados en `main` (2026-12-28, ADR 0020 aceptado); `pnpm verify:full` verde sobre el árbol integrado

Origen: candidato 1 ("Sólido · Coding Agent UI") del architecture review
`architecture-review-es` (2026-11-19): extraer un store de sesión headless y un único módulo de
composer. Los candidatos 3 (Bridge↔Worker, ADR 0016), 4 (Bridge, ADR 0018), 5 (Workspace,
ADR 0017) y 6 (identidad de mensajes, ADR 0019) ya están implementados; este esfuerzo es el
siguiente de la cadena y no reabre ninguno. La spec del Bridge dejó explícito que este candidato
hereda un seam limpio: el hook de capacidades único (ticket 04 del Bridge) y el shim
`pi-to-agui-translator.ts`, que "pertenece a los candidatos 1 y 6".

## Problem Statement

La mitad cliente del Coding Agent Client tiene dos módulos superficiales donde debería haber dos
módulos profundos: el estado de la sesión (stream, cursor, reconexión, colas, Message Edit
optimista) atrapado en closures de React, y el composer (texto, chips de Skill, modal de Prompty,
Prompt Refiner, adjuntos) cableado dos veces. Cada afirmación del reporte se verificó contra el
código actual:

| # | Afirmación del reporte | Verificación |
|---|---|---|
| 1 | `useCodingAgent` (1.218L) con 6 máquinas de estado en closures | Confirmado y peor: 1.294 líneas. El store ya existe pero atrapado: `useMemo` en `use-coding-agent.ts:378-727` crea `subscribe/getSnapshot/getServerSnapshot/update` y cierra sobre 4 refs (`cursorRef`, `pendingTerminalCursorRef`, `shouldReconnectRef`, `pendingOptimisticIdRef`, líneas 344-347) y sobre `agentRef`. El ciclo de vida connect/reconnect/snapshot vive en un `useEffect` (728-1038) con `connect`, `loadSnapshot`, `ensureConnected`, `cutStream` y 7 listeners (`visibilitychange`, `freeze`, `resume`, `pagehide`, `pageshow`, `online`, `focus`). Los comandos (1045-1275) cierran sobre `state.isRunning`/`state.isLoading` de React. La interfaz devuelve 16 campos. |
| 2 | `ConnectableHttpAgent` superficial | Confirmado: clase de 75 líneas en `connectable-http-agent.ts`, único consumidor el hook. La superficie que el hook usa es pequeña: `messages`, `isRunning`, `setMessages`, `addMessage`, `subscribe`, `runAgent`, `connectAgent`, `detachActiveRun`, `abortRun`. |
| 3 | Composer en línea en `AgentCodeChat`; el modal lo clona | Parcialmente desactualizado: el Bridge ya quitó los 4 hooks de metadatos del modal (usa `useSessionCapabilities()`), pero la duplicación del shell persiste: ambos surfaces cablean `SkillChip`/`SkillsControl`, `PromptFormModal`, `usePromptRefiner` y controles `Textarea`/`ChatControl` (`agent-code-chat.tsx:74-410` estado y handlers; `markdown-to-session-modal.tsx:46-115`), y el modal incluso omite `isLoadingRefinedPrompt` en `Textarea`. El modal pide `/api/agent/code/models` porque `SessionCapabilitiesData` solo expone el `modelId` actual, no el catálogo para el picker. |
| 4 | `SubagentSessionView` pasa un `modelId=""` ficticio | Confirmado (`subagent-session-view.tsx:35`). Solo consume `items`, `isRunning`, `status`, `turnFiles`; la interfaz ancha le obliga a fingir un modelo para una vista de solo lectura. |
| 5 | `SubagentToolLink` importa acciones `"use server"` | Confirmado: importa `getSubagentSessionAction` de `actions.ts` (`"use server"`). Es su único consumidor en el producto y no existe ruta BFF para esa lectura (el Bridge ya autoriza al padre, pero no hay reader de subagent en `bridge/`). Además, ese import contamina el grafo de `AgentConversation` y obliga a mockear `actions.ts` en **10 suites de tests** de componentes. |
| 6 | 9 suites mockean 6-8 módulos internos | Desactualizado a mejor: las suites del hook ya prueban en el seam HTTP con MSW y 0 `vi.mock` (`use-coding-agent.lifecycle` 1.049L, `guards`, `rehydration`, `ssr`, `ssr-seed`, `message-edit-hook`). Lo que mockea el hook entero son las 8 suites de `agent-code-chat-*` + `message-edit-chat` (4-5 mocks cada una: el hook, el refiner, la conversación, el File Browser). Esas suites son la red de caracterización del refactor. |
| 7 | Solo dos consumidores del hook | `AgentCodeChat` (interactivo completo) y `SubagentSessionView` (solo lectura). El radio de explosión de la extracción es mínimo. |

Hallazgo que abarata el esfuerzo: el store interno ya implementa el patrón
`subscribe/getSnapshot/getServerSnapshot`, batching con rAF (líneas 435-466) y siembra SSR desde
el snapshot. La extracción es mover código atrapado a un módulo propio, no diseñar un store
nuevo. Las refs son estado del store mal ubicado; los comandos deben leer `getSnapshot()` en vez
de closures de React, lo que además elimina la clase de bugs de stale closure.

## Solution

1. **Módulo `CodingAgentSessionStore` libre de framework** (ticket 01). Una factory
   `createCodingAgentSessionStore(args, deps?)` en `lib/features/code/coding-agent-session-store/`
   que absorbe todo lo que hoy vive en el hook. El hook actual mezcla tres ejes de cambio que
   comparten el estado de la sesión (cursor, `shouldReconnect`, id optimista pendiente); el store
   es el único dueño de ese estado compartido, pero **no una sola clase monolítica**: su interfaz
   externa es estrecha (`subscribe`/`getSnapshot`/`getServerSnapshot`, `start() → stop()`,
   `setTurnConfig` y los 5 comandos) y la implementación se descompone en tres piezas internas
   sin exports públicos propios:
   - **El contenedor del estado y wiring** (en el módulo principal): separa explícitamente
     `PublicSnapshot` (inmutable, expuesto a React con siembra SSR, copia defensiva de mensajes y
     batching rAF) de `ControlState` interno (`cursor`, `pendingTerminalCursor`,
     `shouldReconnect`, `pendingOptimisticId`) y `TurnConfig` viva (sembrada en `args` y
     actualizable vía `setTurnConfig`). El wiring de la suscripción al agente aplica el reducer y
     conserva los efectos laterales no puros (supresión del START de tool duplicado, filtrado del
     RUN_ERROR de abort local, trazas de cliente), notificando a React **solo cuando el reducer
     devuelve `snapshotPatch`**.
   - **El reducer de eventos** (`agent-event-reducer.ts`, puro):
     `(event, snapshot, control) → { snapshotPatch?, controlPatch?, defer? }` (status,
     timings/errores de tools, turn-files, colas, cursor y cursor terminal retenido, binding del
     id optimista y `renderKey` en `MESSAGES_SNAPSHOT`, poda de turn-files). Un evento solo de
     control (p. ej. cursor) produce únicamente `controlPatch` y provoca **0 re-renders**. Sin
     transporte, sin React, sin listeners: testeable en node con eventos sintéticos. Absorbe los
     helpers puros que hoy viven en el hook (`statusFromEvent`, `cursorFromEvent`;
     `isDuplicateToolCallStart` queda en el wiring).
   - **El controlador de ciclo de vida** (`session-lifecycle.ts`): `start()` devuelve `stop()`,
     idempotente y **reentrante** (`start → stop → start` sobre la misma instancia para sobrevivir
     a React StrictMode sin dejar el store muerto). Gobierna connect (reintentos y backoff),
     `loadSnapshot` (recuperación tras reset 409), `ensureConnected`/`cutStream`, los 7 listeners
     de página y la suscripción al agente (nunca abierta en SSR). Publica sus resultados como
     `snapshotPatch`/`controlPatch` vía callbacks del store; no conoce el reducer ni los comandos.
   - **Los comandos** (en el módulo principal, sobre el contexto del store): `sendMessage`
     (incluida la dualidad mid-turn y el Message Edit optimista), `enqueueFollowUp`, `clearQueue`,
     `promoteToSteering` y `cancel`, leyendo el estado vivo (`PublicSnapshot`, `ControlState` y
     `TurnConfig`) en vez de closures de React.
   Las dependencias de plataforma se inyectan con defaults de producción: transporte (por
   defecto crea el `ConnectableHttpAgent` con las URLs BFF actuales), `fetch`, objetivos de
   listeners (`document`/`window`) y scheduler rAF. Esto habilita tests unitarios del store en
   entorno node sin React ni jsdom, con un transporte falso que emite eventos.
   Alternativa descartada: tres módulos públicos (store de stream, manager de reconexión,
   runner de comandos) — el estado compartido (cursor/terminal, flag de reconexión, id optimista)
   tendría que cruzar tres seams, reintroduciendo el acoplamiento que se quiere eliminar.
   `useCodingAgent` queda como adaptador React fino (`useSyncExternalStore` + `useEffect` sobre
   `start() → stop()` + `groupItems` memoizado) con **la misma interfaz `UseCodingAgentResult`**,
   así los consumidores y sus suites no cambian en este ticket.
2. **Módulo compartido `CodingAgentComposer`** (ticket 02). Shell controlado del composer:
   `Textarea` con chips de Skill líderes, fila de controles (Skills/Prompty, Undo/Refine, submit
   y acción secundaria), `PromptFormModal` interno y cableado del Prompt Refiner vía props
   agrupadas (`capabilities`, `refiner`, `attachments?`, `leadingControls?`, `secondaryAction?`)
   para evitar una bolsa plana de ~20 props. El borrador (texto, adjuntos, skills seleccionadas)
   sigue siendo estado del padre — en `AgentCodeChat` eso conserva intactos el parked draft del
   Message Edit, la guarda mid-turn y el chip de Pending Message, que son lógica de sesión, no de
   composer. El modal adopta el shell omitiendo las props opcionales que no usa (adjuntos,
   reasoning, acción secundaria de cola), corrige de paso el `isLoadingRefinedPrompt` omitido en
   su `Textarea`, y mantiene su `fetch("/api/agent/code/models")` porque `SessionCapabilitiesData`
   no incluye el catálogo completo para el picker. Los controles extra solo del chat (reasoning,
   adjuntos) entran por `leadingControls`.
3. **Modo solo lectura para Subagent** (ticket 03). Args discriminados por modo: interactivo
   (con `modelId`/`thinkingLevel`) o `{ mode: "readonly" }` (sin modelo; comandos inertes en el
   store y omitidos en el tipo de retorno mediante overloads de TypeScript en `useCodingAgent`).
   `SubagentSessionView` deja de fingir `modelId: ""`. La lectura `toolCallId → subSessionId`
   pasa a una ruta BFF del Bridge autorizada por el padre (`getSubagentSession`), y
   `SubagentToolLink` deja de importar el módulo `"use server"`, eliminando el mock de
   `actions.ts` en 10 suites de tests.
4. **Migración del seam de tests** (ticket 04). Las 8 suites de `agent-code-chat-*` y
   `message-edit-chat` dejan de mockear el hook entero: renderizan contra el store real con MSW
   en las rutas BFF (el patrón que ya usan las suites del hook), y las del composer lo prueban
   con props. Se borran el shim `lib/features/code/pi-to-agui-translator.ts` y su test de
   identidad `pi-to-agui-translator.test.ts` (único consumidor).
5. **ADR y glosario** (ticket 05). ADR que registra los dos seams (store headless tras adaptador
   React fino con `PublicSnapshot`/`ControlState` y `start() → stop()`; composer compartido) y la
   ruta BFF de Subagent, más ajuste de la definición de Coding Agent UI / Client en `CONTEXT.md`.

## Zona protegida: reenganche

Se hereda de la spec del Bridge y sigue vigente: el reenganche (corte al ocultar/congelar,
reconexión desde cursor con replay, recuperación 409) es comportamiento congelado.

1. Ni el cuerpo que el cliente envía a `/connect` ni los parámetros a `/snapshot` cambian; el
   contrato de ambas rutas (status, framing SSE, semántica de cancelación) se conserva.
2. Suites que deben pasar sin cambiar sus aserciones en el ticket 01:
   `use-coding-agent.{guards,lifecycle,rehydration,ssr,ssr-seed,optimistic-reconciliation}`,
   `message-edit-hook`, `connectable-http-agent`, `agent-code-chat-rehydration` y los E2E
   `reconnect.spec.ts` y `worker-restart.spec.ts`. El ticket 01 exige `pnpm verify:full` antes
   del merge por mover el ciclo de vida.
3. La identidad de mensajes (ADR 0019) no se reabre: `renderKeyByMessageId`, el id optimista
   efímero y el binding en `MESSAGES_SNAPSHOT` se mueven tal cual.

## Decisiones cerradas

- **D1 — Ubicación y nombre del store (aprobada).** Carpeta
  `lib/features/code/coding-agent-session-store/` (módulo principal + `agent-event-reducer.ts` +
  `session-lifecycle.ts` internos) con factory `createCodingAgentSessionStore`. El nombre evita
  la colisión con `session-store.ts` (server-only, persistencia DB de sesiones, otro concepto).
- **D2 — Config de turno inicial y dinámica (aprobada).** `modelId`/`thinkingLevel` se pasan
  como valores iniciales en `createCodingAgentSessionStore(args)` (sin ventana vacía en el primer
  render ni en tests síncronos) y se actualizan vía `setTurnConfig({ modelId, thinkingLevel })`
  cuando cambian las props en el adaptador; `sendMessage` lee la `TurnConfig` viva del store.
- **D3 — Forma del modo solo lectura (aprobada con overloads TS).** Unión discriminada en los
  args: interactivo por defecto o `{ mode: "readonly" }` sin `modelId`. En el store los comandos
  son inertes en modo readonly; en `useCodingAgent` los overloads de TypeScript devuelven
  `ReadonlyCodingAgentResult` (sin `sendMessage`/colas/`cancel`) para detectar mal uso en
  compilación sin afectar al modo interactivo.
- **D4 — Lectura de Subagent vía ruta BFF (aprobada).** Nueva ruta
  `GET /api/agent/code/sessions/[sessionId]/subagent?toolCallId=…` que autoriza por el padre con
  el guardián del Bridge y consulta el RPC `getSubagentSession`; se borra
  `getSubagentSessionAction` de `actions.ts`, eliminando el import `"use server"` de
  `SubagentToolLink` y el mock asociado en 10 suites de tests.
- **D5 — Secuencia frente al Prompt Refiner (aprobada).** Los tickets 01 y 03 son independientes
  y pueden ejecutarse primero. El ticket 02 se ejecuta después de los tickets 01–02 de
  `prompt-refiner-improvements` para evitar refactorizar dos veces los mismos call sites de
  `usePromptRefiner`.

## Issues

- `issues/01-extract-session-store.md`
- `issues/02-shared-composer.md`
- `issues/03-readonly-subagent-mode.md`
- `issues/04-test-seam-migration.md`
- `issues/05-adr-and-glossary.md`

## Out of scope

- Cualquier cambio de comportamiento o de protocolo: rutas BFF, payloads de `/connect` y
  `/snapshot`, semántica de colas/Steering/Message Edit (ADR 0007, 0015) y la zona de reenganche.
- El candidato 2 del informe (File Browser, proyección de transcripción, Markdown comentable):
  es un effort separado; el composer no toca `FileBrowserProvider` ni los Response Comments
  más allá de seguir recibiendo `pendingComments` como hasta hoy.
- Cambios en el Coding Agent Worker o en el Bridge más allá de la ruta de lectura del ticket 03.
- `user-message-skills` / presentación de mensajes: la proyección cliente sigue siendo de
  [`groupItems`](../../packages/chatbot/lib/features/code/group-items.ts) en el adaptador React.

## Deploy

Solo toca `packages/chatbot`: requiere `pnpm preview` con rebuild (~1-2 min de parada, previa
aprobación explícita del operador). Sin migraciones ni cambios en el worker.
