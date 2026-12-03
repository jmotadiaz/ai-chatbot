# Spec: Workspace de instancia del Coding Agent Worker

**Status:** ready-for-agent

**Resumen:** hoy el worker reparte su estado (configuración, catálogo de
modelos, extensiones y sesiones) en singletons de módulo sin dueño. Eso obliga
a parchear la comunicación entre el worker y sus extensiones con puentes
`globalThis` y overrides globales. Además, las sesiones históricas solo se
encuentran gracias a un fallback al directorio Pi del host, fuera del
directorio de su Entorno. Esta spec propone un `CodingAgentWorkspace` creado
una vez al arrancar el proceso y dueño único de ese estado. Su beneficio:
desaparecen el puente `globalThis`, el collector duplicado, los overrides y
los resets manuales de tests, y las sesiones de cada Entorno quedan dentro de
su propio directorio.

Espec del Candidato 5 ("Worker Runtime, Registry & In-Process Extensions") de la
revisión de arquitectura del 2026-11-18. Fuente de la evidencia:
`/agent/code/ai-chatbot/a79db631-867d-41a1-ba9c-1a39eefd158b/artifacts/architecture-review`
(publicado en `packages/coding-agent/.pi-prod/artifacts/ai-chatbot/architecture-review/index.html`,
sección `CANDIDATE 5`).

## Problem Statement

El worker es hoy una red de estado a nivel de módulo en lugar de una instancia
configurada. Cuatro síntomas concretos, verificados en el código actual:

### 1. Caches de módulo globales

| Cache | Ubicación | Síntoma |
|---|---|---|
| `sessionRegistry` singleton | `src/session/session-registry.ts:263` (`export const sessionRegistry = new SessionRegistry()`) | estado de sesiones en scope de módulo |
| `overrides` process-wide | `src/runtime/runtime-overrides.ts:24` | registro ambient de la config resuelta (ADR 0011, Decisión 3); verificado: prod/dev registra valores idénticos al bundle (no-op semántico) y los únicos overrides reales son los sandboxes de test vía `startHttpTransport({ runtimeConfig: ctx.workerConfig })` |
| `syncedCatalog` | `src/runtime/gateway-catalog.ts` | catálogo de modelos compartido sin owner |
| `promptCatalogs` por proyecto | `src/runtime/prompts.ts:79` | indexado por proyecto a propósito (su comentario explica por qué un catálogo global se mezclaría entre proyectos); sigue siendo estado de módulo |
| `runtimePromise` (`ModelRuntime`) | `src/runtime/model-runtime.ts` | instancia compartida entre sesiones; se invalida sola cuando cambia la config, pero ningún punto del arranque la construye |

Ninguno se configura desde un único punto al arrancar. Los dos primeros
cualquiera los pisa desde cualquier módulo y los tests los resetean a mano;
`model-runtime` se reinicia solo cuando cambia la config, pero tampoco tiene
un dueño que la construya.

### 2. `session-manager.ts` como fachada de paso

Tras la descomposición del esfuerzo `coding-agent-deepening` (issue 01), la
mayor parte del archivo son re-exports que solo delegan en `SessionRegistry`
/ `TurnRunner` / `SessionQueries` (comentario en `session-manager.ts:68`:
"Re-export facade methods (contract stable with transports/http.ts)"). La
interface del módulo es tan ancha como la unión de los tres módulos que
envuelve; el caller (`transports/http.ts`) podría hablar directamente con la
instancia. El archivo conserva además código propio: la ejecución de
Subagents (`runSubagent` y sus helpers) y las instancias de `TurnRunner` y
`SessionQueries`.

### 3. Doble grafo de módulos para las extensiones first-party

Las extensiones first-party (`extensions/subagent`, `artifacts`, `codegraph`,
`commit-attribution`, `rtk`) se registran como **rutas** vía
`additionalExtensionPaths`, y Pi las carga con **jiti** — un runtime de módulos
separado del worker. Un `import` de código del worker dentro de una extensión
re-evaluaría ese módulo en el grafo de jiti: segunda copia con `sessions` Map
vacío y su propio `AsyncLocalStorage` de tracing. Las consecuencias actuales:

- `src/subagent/subagent-bridge.ts`: el worker publica `runSubagent` en
  `globalThis` vía `Symbol.for` y la extensión lo resuelve en cada llamada —
  contrabando entre runtimes, documentado como tal en el propio archivo.
- `src/subagent/subagent-collector.ts`: copia clonada del collector de Turn para
  subagents que pierde eventos (`RUN_ERROR`, `MESSAGES_SNAPSHOT`) y la
  configuración.
- La extensión `artifacts` corre en "el otro universo": con `overrides` vacío,
  la inyección del `artifactsDir` del sandbox de test se rompe.
- La extensión `subagent` recibe `models=[]`: no ve el catálogo sincronizado.

### 4. Sesiones históricas fuera del directorio del Entorno

Las sesiones nuevas se guardan y se encuentran en el `agentDir` configurado
(957 en `.pi-prod/agent/sessions`, la última escrita el 2026-12-03). El
problema está en el histórico: `src/session/session-file-lookup.ts:77-80`
añade un fallback hardcodeado a `~/.pi/agent` del host y a
`~/coding-agent/sessions`. De las 759 sesiones de ese histórico, 733 tienen ya
copia en `.pi-prod` y 26 solo existen allí (la última del 2026-09-08).
Mientras el fallback exista, todo Entorno (también dev y test) depende de un
directorio del host para encontrar esas sesiones. No es una infracción de
ADR-0002: esa ADR conserva el histórico de prod tal como estaba. Llevarlo al
directorio del Entorno exige enmendarla (ver issue 04).

Coste en tests: 3 hooks de reset (`resetWorkerRuntimeConfigForTests`,
`resetGatewayCatalogForTests`, `resetModelRuntimeForTests`) que sustituyen a
la inicialización real. Los 23 bloques `vi.mock("tracing")` (17 en el reporte)
no son consecuencia de este estado — el tracing ya está apagado en el
Entorno test — y se tratan aparte (issue 05).

## Solution

Un module `CodingAgentWorkspace` con scope de **instancia**, creado **una vez
al arrancar el proceso** (no por sesión), que se convierte en el único dueño de
la configuración, el catálogo y las extensiones:

1. **Workspace configurado al boot.** Constructor que recibe el
   `WorkerRuntimeConfig` ya resuelto (prod/dev: bundle + `.env`; test:
   `createTestWorkerContext()`), lo congela, y crea: el catálogo de modelos y
   la instancia de `ModelRuntime` como campos (sync inicial al arrancar y
   refresco en cada lectura de modelos, como hoy — ADR 0010), la caché de
   Prompts por proyecto (como hoy), y el registro de sesiones como campo
   privado. Se construye una sola vez mediante
   `createCodingAgentWorkspace(config)`, en un archivo propio, a la que llama
   el composition root (`startHttpTransport`). Una regla ESLint
   (`no-restricted-syntax`, scope `packages/coding-agent/src/**`) prohíbe
   `new CodingAgentWorkspace` fuera de ese archivo; los tests quedan fuera de
   la regla porque deben construir sus propios workspaces. Alcance: solo
   traslada lo que ya existe (registro de sesiones, `runSubagent` y sus
   helpers, catálogo y `ModelRuntime`).
2. **Extensiones first-party en-proceso.** Registro vía
   `DefaultResourceLoader({ extensionFactories })` del SDK de Pi (verificado en
   `pi-coding-agent@0.85.1`, `docs/sdk.md` §Extensions): factories *dentro del
   código del worker*, con nombre (`InlineExtension`) para que el arranque las
   liste legibles. Cada factory es una clausura creada en el boot que captura
   el workspace — las extensiones reciben los paths (`artifactsDir`, `agentDir`,
   … del sandbox activo) y los modelos sincronizados **por inyección**, no por
   globals. La lista de factories se ensambla por sesión, porque las sesiones de
   Subagent no cargan la extensión `subagent`. El grafo de jiti queda solo para paquetes
   externos (`additionalExtensionPaths`), que sí deben seguir aislados.
3. **Un Turn collector compartido.** El collector de Turn padre y el de
   Subagent son el mismo módulo instanciado por turno, sin copias clonadas.
   Emite `RUN_ERROR` en ambos: hoy el log de un Subagent queda sin cierre de
   error si `session.prompt` lanza. `MESSAGES_SNAPSHOT` no se emite para
   Subagents, porque la vista dedicada arranca desde `getSessionSnapshot` y la
   instantánea sería redundante; es una opción explícita del collector.
4. **File lookup con scope puro de directorio.** Antes de tocar el código se
   copian al `agentDir` de prod las 26 sesiones que solo existen en el
   histórico del host y se verifica en producción que se abren; después
   `session-file-lookup.ts` elimina el fallback y el lookup falla cerrado
   dentro del `agentDir` del Entorno activo.

### Deletions (el criterio de éxito)

- `src/subagent/subagent-bridge.ts` — el puente `globalThis` deja de tener
  abismo que cruzar.
- `src/subagent/subagent-collector.ts` — un collector, no dos.
- `src/runtime/runtime-overrides.ts` — la config la congela el workspace.
- Los 3 hooks de reset de tests (`resetWorkerRuntimeConfigForTests`,
  `resetGatewayCatalogForTests`, `resetModelRuntimeForTests`): los tests crean
  su propio workspace.
- 22 de los 23 bloques `vi.mock("tracing")`: son sustituciones vacías de
  `getTraceLogger` sobre las que ningún test afirma (issue 05, paso previo).
  `trace-redaction.test.ts` conserva el suyo porque prueba el propio tracing.

### Alineación de dominio

- **ADR nueva** (en inglés, escrita en el issue 01): el estado del worker
  pertenece a una instancia creada al arrancar, y las extensiones first-party
  se registran en proceso. Los dos `AGENTS.md` pasan a resumirla.
- **ADR-0002**: enmendar. Hoy dice que el histórico de prod se conserva en
  `~/.pi/agent`; pasa a decir que vive en el directorio del Entorno. Copiar
  sesiones de producción requiere la aprobación explícita del operador.
- **`AGENTS.md`** (root y `packages/coding-agent/AGENTS.md`): actualizar la
  sección del coding-agent — extensiones first-party se registran vía
  `extensionFactories`; los paquetes externos conservan
  `additionalExtensionPaths`.
- **`CONTEXT.md`**: dar de alta el término `Coding Agent Workspace`, con una
  nota que aclare que no es el Repository sobre el que trabaja el agente. En
  la entrada Project, "workspace" pasa a estar reservada para
  `Coding Agent Workspace` (hoy figura junto a "repo"). El `Subagent Bridge`
  del glossary queda obsoleto y se retira con la eliminación del archivo.

## Issues (desglose acordado en el grilling del 2026-12-03)

| # | Issue | Contenido | Deletions que arrastra |
|---|---|---|---|
| 01 | `01-workspace-instance.md` | `CodingAgentWorkspace` + config congelada; absorbe `runtime-overrides.ts`; `session-manager.ts` se disuelve: los re-exports desaparecen, `runSubagent` y sus helpers pasan al workspace y `transports/http.ts` habla con la instancia; `createCodingAgentWorkspace` en archivo propio + regla ESLint `no-restricted-syntax`; ADR nueva | `runtime-overrides.ts`, los 3 hooks de reset |
| 02 | `02-inprocess-extensions.md` | `extensionFactories` nombradas para las 5 first-party con inyección de paths/models | `subagent-bridge.ts` |
| 03 | `03-unified-turn-collector.md` | Collector compartido padre/subagent; `RUN_ERROR` también en Subagents; `MESSAGES_SNAPSHOT` desactivado para Subagents por opción del collector | `subagent-collector.ts` |
| 04 | `04-directory-scoped-lookup.md` | Copiar las 26 sesiones históricas que faltan, verificar en prod y eliminar el fallback; enmienda de ADR-0002. Requiere aprobación del operador | el fallback de `session-file-lookup.ts` |
| 05 | `05-remove-tracing-mocks.md` | Retirar los `vi.mock("tracing")` que solo sustituyen a `getTraceLogger` (independiente del workspace). Se ejecuta primero | 22 mocks |

Orden de ejecución: **05 primero**, como paso previo mecánico, para que los
cambios de los issues 01 a 03 no mezclen el borrado de los mocks con cambios de
comportamiento. Después **01** (define la instancia que inyecta el resto). 02 y
03 son independientes entre sí pero ambas dependen de 01. 04 es autónoma, pero
toca el estado de producción: necesita la aprobación del operador y no se
ejecuta como hotfix.

## Decisiones del grilling (2026-12-03)

- **Nombre**: se mantiene `CodingAgentWorkspace` y el slug del effort.
- **Glosario**: "workspace" queda reservada para `Coding Agent Workspace` en
  la entrada Project de `CONTEXT.md`.
- **Alcance del issue 01**: solo traslada lo que ya existe. El reaper de
  sesiones idle, el guard de Subagent uniforme y el chequeo único `isRunning`
  quedan fuera (ver Out of scope).
- **Construcción única**: `createCodingAgentWorkspace(config)` en un archivo
  propio es el único punto donde se usa `new CodingAgentWorkspace`; el
  composition root la llama. Una regla ESLint `no-restricted-syntax` sobre
  `packages/coding-agent/src/**` lo prohíbe en el resto de `src/`.
- **ADR**: nueva, en inglés, escrita en el issue 01.
- **Collector de Subagents**: emite `RUN_ERROR`; no emite `MESSAGES_SNAPSHOT`,
  por una opción explícita del collector.
- **Mocks de tracing**: se retiran primero (issue 05). Ningún test afirma sobre
  ellos; `trace-redaction.test.ts` conserva su simulación.

## Out of scope

- El reaper de sesiones idle, el guard de Subagent uniforme y el chequeo único
  `isRunning`: es funcionalidad nueva sin problema asociado en este effort. El
  reaper tendrá su propia spec.
- Los "Pi social tests": ningún test está bloqueado hoy por el estado de
  módulo. Los 3 tests que simulan el SDK de Pi lo hacen para no construir una
  sesión real en un test unitario.

- Cambiar el contrato RPC de `transports/http.ts` hacia el chatbot: los nombres
  RPC son estables; solo cambia su destino interno (workspace en vez de
  facade).
- Mover las extensiones de **paquetes externos** a `extensionFactories` —
  jiti es deliberado para ellas.
- El seam `SessionEventLog`/replay y el módulo de eventos AG-UI (issues del
  esfuerzo `coding-agent-deepening`, no reabrir aquí).
- Session Resources para `pi-packages.ts` (candidato no priorizado del reporte
  2026-09-01).

## Flujo por issue

1. Sesión nueva: leer el issue → invocar la skill `grilling` con el operador
   antes de implementar.
2. Side effects inline vía `domain-modeling` (término nuevo → `CONTEXT.md`;
   decisión load-bearing → ADR en `docs/adr/`).
3. Verificación: `pnpm --filter coding-agent test:unit` por defecto;
   `pnpm verify:fast` al cerrar cada issue.

## Comments

### 2026-11-20 · Review: propósito real de `overrides` (`runtime-overrides.ts`)

Pregunta del operador: ¿cuál era el propósito del overrides process-wide y se
produce algún override hoy?

Respuesta verificada contra el código:

- **Propósito**: bus ambient de config (ADR 0011 §6). `startHttpTransport()`
  resuelve la config una vez y la registra ahí, para que los singletons de
  módulo (`sessionRegistry`, facade `session-manager`, `turnRunner`/
  `runSubagent`, `runtime-factory`, resolvers de paths) lean "la config del
  proceso" sin plomería de parámetros. Segundo papel, documentado en el propio
  archivo: amortiguar el doble grafo de jiti — las extensiones obtienen una
  copia vacía de este módulo y "es seguro porque el composition root solo
  registra valores iguales a los defaults del bundle".
- **Overrides reales hoy**: ninguno en prod/dev. El entrypoint
  (`src/transports/http.ts` como main) llama
  `startHttpTransport({ port })` sin `runtimeConfig`, así que lo registrado es
  exactamente `defaultWorkerRuntimeConfig()` — un no-op semántico. Los únicos
  overrides genuinos son los sandboxes de test
  (`startHttpTransport({ runtimeConfig: ctx.workerConfig })` en
  `http-transport-stream-error`, `artifacts-server`, `rpc-conformance`), de
  ahí el hook `resetWorkerRuntimeConfigForTests()`.
- **Implicación para el issue 01**: el módulo no es configuración operativa —
  es un canal de inyección para tests + un workaround del doble grafo. Con el
  workspace (config congelada en la instancia) ambos papeles desaparecen, lo
  que confirma la deletion de `runtime-overrides.ts` como criterio de éxito
  y no como pérdida de funcionalidad.

### 2026-12-03 · Review: contraste de la spec con el código

Hallazgos corregidos en esta revisión:

- **Issue 04**: el fallback no es una infracción de ADR-0002; es la medida que
  conserva el histórico de prod. Las sesiones nuevas ya se guardan en el
  `agentDir` configurado (957 en `.pi-prod`, la última del 2026-12-03). Del
  histórico de `~/.pi/agent/sessions` (759), 733 tienen copia en `.pi-prod` y
  26 no (la última del 2026-09-08). Decisión del operador: copiar esas 26,
  verificar en prod y eliminar el fallback, con enmienda de la ADR.
- **Catálogo**: "sync una vez" rompía el hot reload de ADR 0010
  (`refreshGatewayCatalog` en cada `getAvailableModels()`). El workspace
  conserva el refresco.
- **`vi.mock("tracing")`**: no dependen del workspace (tracing apagado en el
  Entorno test; solo 3 tests simulan el SDK de Pi). Pasan al issue 05 como
  retirada independiente.
- Correcciones menores: nombre real de los hooks de reset, contenido de
  `session-manager.ts`, `model-runtime.ts` añadido a la tabla, caché de
  Prompts por proyecto, referencia a ADR 0011 (Decisión 3, no §6).
- Sin verificar: la fecha del "reporte 2026-09-01" citado en Out of scope.

### 2026-12-03 · Grilling de la spec

Se resolvieron los cuatro pendientes y tres decisiones que surgieron durante
la sesión; el resultado está en "Decisiones del grilling". Cambios de orden:
el issue 05 pasa a ejecutarse primero. Corrección: la entrada anterior de esta
misma fecha no lo afirmaba, pero la spec sí decía que 8 mocks de tracing
afirman sobre logs; es falso, los 23 solo sustituyen a `getTraceLogger`.
