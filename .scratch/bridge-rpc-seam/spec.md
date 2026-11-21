# Spec: Endurecer el seam Bridge↔Worker (Stream & RPC)

**Status:** resolved — implemented on feat/rtk-extension (merge range 6d166c99..HEAD, ADR 0016)

Origen: candidato #3 ("Strong · Top Recommendation") del architecture review publicado en la
sesión `a79db631-867d-41a1-ba9c-1a39eefd158b` (artifact `architecture-review`). El candidato fue
profundizado y verificado claim por claim contra el código real junto al operador: los siete
defectos del reporte se confirman con evidencia `file:line` (abajo), y las decisiones de diseño
del lado de tests ya están conversadas y cerradas (ver "Decisiones ya tomadas").

## Problem Statement

El seam entre el chatbot (routes BFF + `WorkerClient` + relay SSE) y el worker (`/rpc`,
`handleRpc`) encuadra los errores de forma inconsistente, y ninguna suite puede verlo porque cada
lado se testea contra sus propios dobles:

1. **Errores pre-stream de `sendPrompt` se enmarcan como 200 JSON y el cliente los traga.**
   `rewindForMessageEdit` y los guards de modelo lanzan antes de crear el stream
   (`packages/coding-agent/src/session/turn-runner.ts:632-665`); el catch de `handleRpc` los
   convierte en `jsonResponse(null, id, { code: -32603 })` — siempre HTTP 200 con
   `Content-Type: application/json` (`packages/coding-agent/src/transports/http.ts:519-527`,
   `jsonResponse` no tiene campo status). `WorkerClient.sendPrompt` solo chequea `!res.ok` y
   devuelve ese cuerpo como stream (`packages/chatbot/lib/features/code/worker-client.ts:196-213`);
   el relay lo parsea como ndjson, cuenta `stream.malformed` ×N y el SSE del route cierra con cero
   eventos y sin terminal (`packages/chatbot/app/(chat)/api/agent/code/route.ts:207-241` no tiene
   `emitTerminalIfNeeded`). Resultado visible: **un Message Edit rechazado es un turno que no
   arranca ni falla** (ADR 0015 rota de facto).

2. **El catch 409 de `connect/route.ts` es código muerto.** El mismatch de epoch lanza dentro de
   `resolve()` que corre en `start()` del `ReadableStream` (`turn-runner.ts:206-217`) →
   `controller.error(err)` después de que `handleRpc` devolvió `Response(stream, 200)` →
   `writeFetchResponseToNode` ya flusheó headers y hace `res.destroy(err)`
   (`http.ts:76-82`). El cliente ve un corte de socket a mitad de body, el route emite
   `RUN_ERROR`, y la rama `err.message.includes("Cursor epoch mismatch") → 409` de
   `packages/chatbot/app/(chat)/api/agent/code/connect/route.ts:120-125` **jamás se ejecuta**
   (ADR 0007 rota de facto).

3. **IDs invertidos en `jsonResponse`.** La validación de `branchFromMessageId` llama
   `jsonResponse(id, 0, …)` — `id` cae en el slot de `result` y la respuesta sale con `id: 0`,
   incorrelacionable (`http.ts:249-252`). Además los parse errors usan `id: 0` en vez de `null`
   (spec JSON-RPC 2.0). El resto de call-sites está bien.

4. **Mapeo de errores por regex de prosa.** `queueWorkerErrorResponse` adivina el status HTTP por
   el texto en inglés del mensaje (`packages/chatbot/app/(chat)/api/agent/code/queue.ts:68-86`)
   aunque `WorkerRpcError` ya lleva `code`. Causa raíz: el worker colapsa todo lo que no es
   `QueueConflictError` a `-32603`, así que "Session not found" solo se distingue por redacción.
   Cambiar la redacción de un mensaje rompe el mapeo HTTP silenciosamente.

5. **Cuatro copias de la tabla de métodos RPC.** Dispatch, `summarizeRpcParams` y
   `summarizeRpcResult` en `http.ts` (~17 casos cada una) + `summarizeWorkerRpcParams` en
   `worker-client.ts`. Cada método nuevo exige tocar 5 sitios en 2 paquetes.

6. **40 subpath exports con 6 consumidores reales.** `packages/coding-agent/package.json` exporta
   40 subpaths; los únicos consumidores externos son 6 subpaths del chatbot (`agui/event` ×3
   archivos, `agui/pi-to-agui-translator`, `artifacts`, `runtime/attached-files`) — los tests del
   propio worker importan por ruta relativa, no por exports. Además
   `packages/chatbot/lib/features/code/pending-queues.ts` duplica a mano los helpers del worker
   ("Mirrors the worker's `pending-queues.ts` over the same JSON shape").

7. **El stub de E2E ya divergió del protocolo real.** El route in-app
   `packages/chatbot/app/(chat)/api/agent/code/worker-stub/rpc/route.ts` (activo solo en test,
   conectado vía `codingAgentWorkerUrl` de `config.test.ts:22`) difiere del worker real: método
   desconocido → 404 (real: 200 + `-32601`), `id` siempre `1`, sin `pending` en snapshot, sin paths
   de error ni conflictos de cola. Y los unit tests de los routes mockean la clase
   (`vi.mock("@/lib/features/code/worker-client")`, p.ej. `message-edit-route.test.ts:46`,
   `connect-route.test.ts:57`), sustituyendo justamente el código que toma las decisiones de
   framing. **Ningún defecto 1-4 es visible para suite alguna.**

## Solution

- **Ownership del wire en el paquete proveedor (decisión del operador).** `WorkerClient`
  (con `WorkerRpcError`/`workerErrorDetails`) se muda de `lib/features/code/worker-client.ts`
  (chatbot) a `coding-agent/client`: el paquete que posee el servidor (`transports/http.ts`)
  posee también el cliente oficial del wire. El chatbot lo importa y le inyecta la URL
  (`config.codingAgentWorkerUrl()`) en su punto de composición — el cliente no lee la config del
  consumidor. Con ello: un solo PR evoluciona las dos mitades del contrato, la duplicación de
  tipos (`PendingQueues`, cursor, JSON-RPC) muere por construcción, y el **conformance testing
  pasa a ser un test interno del paquete** — `startHttpTransport` real en un puerto efímero
  contra `WorkerClient` real, sin que coding-agent importe nunca código del chatbot. Es la
  aplicación al worker del patrón que el repo ya usa con el Model Gateway: el proveedor posee
  su protocolo y su toolkit; los consumidores los importan.
- **Módulo `coding-agent/protocol`** con el wire del RPC (request/response, `Cursor`,
  `PendingQueues`, códigos de error tipados: `QueueConflict=409`, `SessionNotFound`, `CursorEpochMismatch`,
  `InvalidParams`) consumido por el cliente y el servidor del paquete. Los tipos dan protección
  de drift estructural (compilación); **no bastan** para contract testing (el defecto 3 es
  type-safe), así que se añade la suite de conformance runtime.
- **Contrato de framing explícito (cambio deliberado, ADR):** los errores pre-stream se validan
  ANTES de construir el stream y se responden como JSON-RPC error con **status HTTP real**
  (409/404/400) vía un campo `status` nuevo en `jsonResponse`. El mismatch de epoch pasa a ser
  error tipado pre-stream → el catch 409 de `connect/route.ts` revive. Se rompe deliberadamente la
  promesa actual "RPC stays 200, error sale por el body" (`createEventStream`).
- **`WorkerClient` profundo (ya en coding-agent):** los métodos de stream detectan respuestas
  `application/json` y lanzan `WorkerRpcError(code)`; los routes BFF mapean `workerErrorDetails`
  → status HTTP (el banner de error de Message Edit vuelve a funcionar). Las regexes de
  `queue.ts` mueren a favor del mapeo por código.
- **Tabla declarativa única** `RPC_METHODS` (validate/handler/summarizeParams/summarizeResult por
  método) en `http.ts`, en lugar de los cuatro switches.
- **Stub externo contract-checked:** el `worker-stub` sale de `app/`; los escenarios se declaran
  una vez contra `protocol` y se renderizan con dos adaptadores — **MSW** para los unit tests de
  los routes (intercepta el `fetch` del proceso) y un **servidor de escenarios standalone** para
  E2E (el MSW de vitest no puede interceptar tráfico cross-proceso), conectado por el plug ya
  existente: cambiar `codingAgentWorkerUrl` en `config.test.ts`. Más un **test de conformance**
  que ejecuta `handleRpc` real contra `WorkerClient` real con los mismos escenarios.

## Decisiones ya tomadas con el operador

- **El cliente del RPC es implementación de coding-agent**, no del chatbot: el paquete posee
  servidor + cliente oficial, el conformance testing es interno, y el chatbot consume el cliente
  con la URL inyectada en su punto de composición.
- **Unit tests del chatbot:** intercepción MSW del HTTP del BFF; el cliente y el relay siempre
  reales.
- **E2E:** servidor de escenarios standalone; el mecanismo de redirección es la config de
  Environment (ADR 0011), ya en uso hoy vía el loopback al stub in-app.
- **Cero líneas mockeadas del package chatbot en este seam** (el `vi.mock(WorkerClient)` y el
  route stub in-app desaparecen; los dobles viven fuera del paquete, en el toolkit de escenarios
  del proveedor).
- **Contract testing = tipos compartidos + conformance runtime.** Los tipos evitan el drift
  estructural; la suite de conformance evita el drift de comportamiento. Ninguno sustituye al
  otro.
- **Cambio de contrato de framing aprobado** (2026-11-20): el operador aprobó romper el
  "RPC stays 200, error sale por el body" a favor de validación pre-stream con status HTTP
  reales (409/404/400). El ADR del ticket 04 se redacta con la dirección ya aprobada; su revisión
  pre-merge queda limitada a la fidelidad del texto. El despliegue sigue requiriendo la ventana
  de ~1-2 min según las guardrails.
- **Colapso de exports, opción (a)** (2026-11-20): completo 40 → ~7 en un PR, con el inventario
  como gate obligatorio y sin renombres cosméticos; excepción solo si el inventario revela un
  consumidor genuinamente costoso de migrar.
- **Redacción de traces, opción (b) agresiva** (2026-11-20): fuera los tres portadores de
  contenido (`promptPreview`, `systemPromptPreviewBefore`, `appendSystemPrompt`); los conteos
  y `skillPaths` se conservan, idealmente plegados al summary del stream.
- Fuera de alcance de este spec quedan los demás seams que mockean esos mismos archivos de test
  (`withAuth`, `session-store`, `tracing`).

## Registro de decisiones del operador

Todas las decisiones de dirección del spec están tomadas (2026-11-20). Este registro conserva
las opciones que se consideraron y la resolución de cada una.

### 1. Alcance del colapso de exports (ticket 08) — RESUELTA (2026-11-20)

**Qué se decide:** hasta dónde baja la superficie pública de `coding-agent` en un solo cambio.

**Opciones:**

- **(a) Colapso completo, 40 → ~7 en un PR:** los subpaths con consumo real —
  `agui/event`, `agui/pi-to-agui-translator`, `artifacts`, `runtime/attached-files` (hoy, todos
  del chatbot) — más los nuevos `./protocol` y `./client`. El resto de los 40 no tiene ningún
  consumidor: los tests del propio worker importan por ruta relativa. TypeScript falla cualquier
  import huérfano, así que el riesgo residual es tooling que resuelva por subpath sin pasar por
  el compilador (jiti de las extensiones, `additionalExtensionPaths` del SDK de Pi) — el ticket
  lo verifica antes de eliminar nada.
- **(b) Colapso con excepciones temporales:** mismo destino final, pero conservando
  provisionalmente cualquier subpath que el inventario (primer checkbox del ticket) revele
  consumido fuera de lo listado.

**Qué decide esto:** el radio de blast del ticket. La opción (a) es más limpia pero confía en el
inventario; la (b) es más cauta a costa de dejar superficie viva que habrá que retirar después.

**Resolución:** se adopta la opción (a) — colapso completo 40 → ~7 en un PR, con el
inventario como gate obligatorio y sin renombres cosméticos. Un subpath inesperado y trivial se
migra en el mismo PR; solo uno genuinamente costoso se difiere como excepción explícita. El
ticket 08 queda desbloqueado.

### 2. Redacción de traces (ticket 09) — RESUELTA (2026-11-20)

**Qué se decide:** el destino de los logs de depuración `debug.agent_state` y
`debug.prompt_bootstrap_before` (`turn-runner.ts:614-630`), que escriben al JSONL de traces
contenido sensible: `promptPreview` (300 chars del prompt **ya expandido** — en un `.prompty`
incluye los valores renderizados del usuario), `systemPromptPreviewBefore`, y detalles de
modelo (`baseUrl`, `compat`).

**Opciones:**

- **(a) Eliminación completa:** parecen legado de una investigación puntual; se pierde el
  diagnóstico rápido de bootstrapping de prompts a cambio de cero contenido de usuario en
  traces.
- **(b) Redacción:** conservarlos con longitudes/contadores en vez de previews; mantiene el
  diagnóstico de tamaños pero pierde la vista de "qué vio el modelo".

**Resolución:** se adopta la opción (b) agresiva — eliminar los tres portadores de contenido
(`promptPreview`, `systemPromptPreviewBefore`, `appendSystemPrompt`); los conteos y
`skillPaths` se conservan, idealmente plegados al summary existente del stream en vez de un
evento `debug.*` aparte, dado el diagnóstico vivo de purga-skills.

### 3. Sign-off del cambio de contrato de framing (ticket 04) — RESUELTA

Aprobada por el operador el 2026-11-20: el worker pasa a validar los errores pre-stream antes de
construir el stream y a responderlos con status HTTP tipados (409/404/400), rompiendo
deliberadamente el contrato implícito actual ("el RPC responde 200 y el error sale por el body").
El ADR del ticket 04 se redacta con esta dirección ya aprobada; la revisión pre-merge queda
limitada a la fidelidad del texto. El despliegue requiere la ventana de ~1-2 min aprobada por
el operador según las guardrails de producción.

**Qué NO está bloqueado mientras tanto:** los tickets 01, 02 y 03 (y el relevamiento del 09)
pueden ejecutarse hoy; 04 ya puede implementarse y mergea tras la revisión de su ADR.

## User Stories

1. Como usuario que edita un mensaje mientras corre un turno, quiero ver el rechazo como banner
   de error en el composer, y no un turno que nunca arranca.
2. Como usuario tras un reinicio del worker, quiero que mi cliente obsoleto reciba un 409 limpio
   que dispare la resincronización de cursor, y no un corte de socket con `RUN_ERROR`.
3. Como cliente JSON-RPC del worker, quiero que cada error llegue con el `id` de mi request, para
   poder correlacionarlo.
4. Como mantenedor del chatbot, quiero que el mapeo de errores HTTP se haga por código numérico,
   para que la redacción de un mensaje del worker nunca cambie el status que ve el usuario.
5. Como mantenedor del seam, quiero declarar cada método RPC una sola vez, para que añadir un
   método sea una entrada de tabla y no 5 ediciones en 2 paquetes.
6. Como autor de unit tests de los routes BFF, quiero interceptar el HTTP con MSW y correr el
   `WorkerClient` y el relay reales, para que un cambio de framing del worker rompa mis tests.
7. Como autor de E2E, quiero escenarios del worker declarados contra `protocol` y montados en un
   servidor standalone, para poder escribir journeys de error (409, epoch mismatch) hoy imposibles.
8. Como mantenedor de coding-agent, quiero que la superficie pública del paquete sean solo los
   subpaths que alguien consume, para que lo interno pueda refactorizarse sin miedo.
9. Como operador, quiero que nada de esto toque producción sin `pnpm verify:fast` verde y sin que
   el ADR del cambio de contrato haya sido revisado.
10. Como mantenedor de coding-agent, quiero poseer servidor y cliente oficial del mismo wire,
    para que su contrato se testee internamente en mi suite y un PR jamás cambie una mitad sin
    la otra.

## Implementation Decisions

Secuencia incremental (los pasos 0-2 reparan garantías ADR 0007/0015; 3-5 impiden recaída):

| Paso | Ticket | Contenido | Riesgo |
|---|---|---|---|
| 0 | 01 | Fix IDs invertidos de `jsonResponse` + `id: null` en parse errors | Trivial |
| 0.5 | 02 | Mudanza del cliente a `coding-agent/client` (mecánica, URL inyectada) | Bajo |
| 1 | 03 | Cliente detecta JSON error en streams; routes BFF mapean a HTTP | Bajo |
| 2 | 04 | `protocol`, errores tipados pre-stream, status HTTP reales, 409 de epoch, ADR | Medio |
| 3 | 05 | Tabla declarativa de métodos (la cuarta copia del summarize muere sola) | Refactor mecánico |
| 4 | 08 | Colapso de exports 40 → ~7 | Amplio |
| 5 | 06 + 07 | Conformance interno + MSW en unit; servidor de escenarios + borrado del stub in-app | Medio |

El ticket 09 (redacción de traces) es independiente y puede ejecutarse en cualquier momento.

Reglas de verificación (production is LIVE): nunca `build` ni pm2; `pnpm verify:fast` para cada
ticket, suites enfocadas (`pnpm --filter chatbot test:unit tests/unit/agent-code/…`,
`pnpm --filter coding-agent test:unit tests/unit/rpc/…`) durante la iteración.

## Non-goals

- Los otros seams mockeados en los mismos archivos de test (`withAuth`, `session-store`,
  `tracing`): quedan con sus propios análisis.
- Cambios en el protocolo AG-UI de eventos del stream (solo el framing de errores pre-stream).
- Renombrar/rediseñar métodos RPC existentes: el wire se preserva salvo el framing de error.

## Comments

### 2026-11-20 — implemented

All nine tickets implemented and merged to `feat/rtk-extension` (commits `c96a6f54`..`9ee9eef2` plus review fixes). Two-axis code review (Standards + Spec) run post-merge; all findings addressed in `spec/bridge-rpc-seam-review-fixes`. Deployment of the framing contract change (ADR 0016) still requires the approved ~1-2 min `pnpm preview` window.
