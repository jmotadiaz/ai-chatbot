# Spec: Consolidar el Coding Agent Bridge, la autorización y el bootstrap de sesión

**Status:** implementado — las cinco decisiones del operador están cerradas (2026-11-20); tickets 01–06 mergeados en main (2026-12-04)

Origen: candidato 4 ("Sólido · Coding Agent Bridge") del architecture review `architecture-review-es`
(publicado 2026-11-19). El candidato 3 (seam Bridge↔Worker, ADR 0016) y el 5 (Coding Agent
Workspace, ADR 0017) ya están implementados; este plan se apoya en ambos y no reabre ninguno.

## Problem Statement

La mitad servidora del Coding Agent Client no tiene un módulo propio. Lo que debería ser una
decisión única — quién puede acceder a qué Coding Agent Session, y qué se necesita para abrir una —
está repartido entre 21 módulos de ruta de Next.js, `actions.ts`, `session-bootstrap.ts` y cuatro
hooks de cliente. Cada afirmación del reporte fue verificada contra el código actual:

| # | Afirmación del reporte | Verificación |
|---|---|---|
| 1 | 21 módulos de ruta, 4 muertas | 21 ficheros, 1 280 líneas. Sin consumidor en el producto: `projects/route.ts` (el sidebar usa la server action), `[project]/sessions/route.ts` (GET y POST) y la action `getCodingAgentSession`. `sessions/[id]/status/route.ts` no la usa el producto pero sí dos specs E2E como sonda. |
| 2 | 4 hooks CSR de metadatos | Confirmado: `use-coding-agent-{session-model,session-thinking-level,skills,prompts}`. `MarkdownToSessionModal` además repide `/models` y usa los hooks de skills/prompts sin semilla. |
| 3 | Semilla nula provoca un refetch de `/model` | Parcial: es la ambigüedad documentada en `types.ts:60-65` (`modelId: null` significa "no pude preguntar" y también "no hay modelo"). Cuesta una petición en cada sesión creada desde el botón de nueva sesión; no es un defecto de corrección. |
| 4 | Carrera de `/skills` y `/prompts` en sesión fría | Confirmado, y la causa está en el worker: `SessionRegistry.resolveSessionEntry` (`session-registry.ts:165-229`) no dedupe llamadas concurrentes. Dos `initializeSession` sobre una sesión sin materializar crean dos runtimes de Pi; el perdedor queda huérfano y nunca se libera. También ocurre entre `initializeSession` de la ruta de run y la de `connect`. |
| 5 | 10 parsers de `pathname.split("/")` | Son 11. La causa es que el adaptador `withAuth` descarta el contexto de ruta y no entrega `params`. |
| 6 | Subagent se salta la propiedad | Confirmado. `/snapshot` y `/connect` reenvían `parentSessionId` y `project` del cliente sin comprobar que el usuario es dueño del padre; el worker solo verifica la relación hijo↔padre (`session-entry.ts:50-58`). `getSubagentSessionAction` hace lo mismo. |
| 7 | `/files`, `/changes` y `/artifacts` se saltan la propiedad | Confirmado, pero no es un refactor: no existe relación usuario↔Repository en el esquema. Ver D1. |
| 8 | Duplicación `actions.ts` ↔ `route.ts` | Confirmado: reconciliación modelo↔catálogo en 4 sitios, etiqueta del primer Turn en 2, emparejamiento prompts+sesiones en 2, `new WorkerClient(config…)` en 15 sitios (rutas, bootstrap y actions), comprobación de sesión con 404 en 10 rutas. |
| 9 | Rama `env === "test"` | Confirmado (`actions.ts:66-69`). La config de test ya apunta `codingAgentProjectsRoot` a `coding-agent-projects/`, pero ese directorio no existe. |
| 10 | Hasta 5 RPC + DB + catálogo por render | Confirmado: 5 RPC, 3 consultas de DB y 1 fetch de catálogo, con waterfall snapshot → `Promise.all`. |

Hallazgos no presentes en el reporte:

- **`trace/route.ts` no exige autenticación** ni valida el cuerpo: cualquiera que alcance el
  servidor puede escribir líneas en disco mientras el tracing esté activo.
- **Con registro abierto (`/register`) y el chatbot en `*:8085`**, cualquier usuario registrado
  puede leer cualquier fichero bajo la raíz de proyectos a través del File Browser, `.env`
  incluido (el `DENYLIST` solo filtra el listado, no la lectura por ruta).

## Solution

Un módulo profundo **Coding Agent Bridge** (`packages/chatbot/lib/features/code/bridge/`,
`server-only`) que sea la única puerta de acceso del servidor al Coding Agent Worker:

1. **Guardián de propiedad único.** Una función resuelve el acceso a una sesión en tres
   resultados: dueño, Subagent de un padre propio, o no encontrada. Las rutas dejan de llamar a
   `getSession` por su cuenta. Un Subagent se autoriza siempre a través de su padre, y el
   `project` se deriva de la fila del padre en vez de venir del cliente.
2. **Un lector por dato.** Modelo (con la reconciliación del catálogo), nivel de razonamiento,
   skills, prompts y snapshot tienen una implementación cada uno, compartida por el render
   del servidor y por la ruta de recuperación. Hoy solo el snapshot funciona así.
3. **Bootstrap tri-estado.** Cada campo distingue "el servidor no pudo preguntar" de "preguntó y
   la respuesta es vacía". Solo el primero hace que el cliente vuelva a pedir.
4. **Una ruta de capacidades.** Las cuatro rutas GET de metadatos se sustituyen por una que
   devuelve el mismo perfil que el bootstrap, usando las mismas funciones. Mantiene la
   degradación al cliente cuando el worker no respondió en el render y elimina la carrera de
   `/skills` + `/prompts`: una petición, una inicialización.
5. **Adaptadores de transporte finos.** `withAuth` entrega `params`; desaparecen los 11 parsers de
   `pathname` y los 404/400 escritos a mano en cada ruta.
6. **Single-flight en el worker.** `resolveSessionEntry` dedupe inicializaciones concurrentes y
   libera el runtime perdedor. Es la corrección de la causa raíz del punto 4.

## Zona protegida: reenganche

El reenganche es prioritario para el operador. Es todo lo que recupera el stream de un Turn en
curso cuando la pestaña pierde y recupera el foco, y vive en tres sitios:

- `use-coding-agent.ts` (efecto de reconexión, ~líneas 833-955): corta el stream al ocultarse,
  congelarse o abandonar la página (`visibilitychange`, `freeze`, `pagehide`); reengancha desde
  el último cursor al volver a ser visible, reanudarse, reaparecer, recuperar red o recuperar el
  foco (`visibilitychange`, `resume`, `pageshow`, `online`, `focus`). Sin cursor, vuelve a pedir
  el snapshot.
- `ConnectableHttpAgent`: `connectAgent` y la aborta del stream.
- Rutas `POST /api/agent/code/connect` y `GET /sessions/[id]/snapshot`: cursor y epoch, `409` de
  reinicio de cursor, `RUN_STARTED` y terminal sintéticos, autorización de Subagents.

Reglas para todos los tickets de este esfuerzo:

1. `use-coding-agent.ts` y `ConnectableHttpAgent` no se modifican. Ni el cuerpo que el cliente
   envía a `/connect` ni los parámetros que envía a `/snapshot` cambian, aunque el servidor deje
   de usar alguno de ellos.
2. El contrato de `/connect` y `/snapshot` se conserva: mismos códigos de estado, mismo encuadre
   SSE, misma semántica de cancelación y de abort del cliente.
3. Pruebas que deben pasar sin cambiar sus aserciones: `connect-route`, `mid-run-reconnect-route`,
   `connectable-http-agent`, `use-coding-agent.{guards,lifecycle,rehydration}`,
   `agent-code-chat-rehydration`, `reconnect-prelude-agui`, `reconnect-repro` y los E2E
   `reconnect.spec.ts` y `worker-restart.spec.ts`. Los tickets 01, 02 y 03 exigen además
   `pnpm verify:full` antes del merge.
4. La rama de Subagent de `/connect` y `/snapshot` hoy no tiene ninguna prueba de ruta. El ticket
   01 la cubre primero con pruebas de caracterización, y después cambia la autorización.

## Decisiones del operador

- **D1 — Acceso a Repository: no actuar** (2026-11-20). No se restringe el registro ni se
  introduce acceso por usuario a Repository. File Browser, Artifact y cambios quedan fuera de
  este esfuerzo y el guardián cubre solo sesiones y Subagents.
- **D2 — RPC único de bootstrap en el worker: aplazado** (2026-11-20). Se mide primero cuánto
  tarda hoy la apertura de la página; si llega a molestar, se retoma con datos.
- **D3 — Ruta de recuperación: conservar una** (2026-11-20). Las cuatro rutas GET de metadatos se
  sustituyen por una. No forma parte del reenganche: cubre modelo, nivel de razonamiento, skills
  y prompts cuando el worker no respondió en el render.
- **D4 — Sonda `status` en E2E: aprobada** (2026-11-20). Se sustituye por `snapshot.running` y
  se borra la ruta.
- **D5 — Listado de proyectos en test: aprobada** (2026-11-20). El setup del Test Environment
  crea `coding-agent-projects/ai-chatbot`.

## Issues

- `issues/01-subagent-authorization-through-parent.md`
- `issues/02-worker-initialize-single-flight.md`
- `issues/03-bridge-module-extraction.md`
- `issues/04-capabilities-tri-state.md`
- `issues/05-remove-dead-routes-and-test-branch.md`
- `issues/06-bridge-adr-and-glossary.md`

## Out of scope

- RPC único de bootstrap en el worker (decisión D2).

- Acceso por usuario a Repository, File Browser y Artifact (decisión D1).
- Eliminar `pi-to-agui-translator.ts`: es un re-export de 6 líneas que pertenece a los
  candidatos 1 y 6.
- Reorganizar `useCodingAgent` y el composer (candidato 1). El hook de capacidades del ticket 04
  le deja a ese candidato un seam limpio.

## Deploy

Los tickets 01 y 03–05 solo tocan el chatbot: requieren `pnpm preview` con rebuild (1–2 min de
parada, aprobación del operador). El ticket 02 toca el worker y requiere reiniciar `:3015`.
