# 01 · `CodingAgentWorkspace` — instancia dueña del estado del worker

Status: ready-for-agent
Blocked by: 05

Fuente: `.scratch/coding-agent-workspace/spec.md` — §Problem Statement 1 y 2,
§Solution punto 1, §Decisiones del grilling (nombre, alcance, construcción
única, ADR), §Comments 2026-11-20 (por qué `runtime-overrides.ts` es un canal
de inyección de tests, no configuración operativa).

## Evidencia

Caches de módulo sin dueño, ninguno configurado desde un único punto de
arranque:

- `src/session/session-registry.ts` — `export const sessionRegistry = new SessionRegistry()`.
- `src/runtime/runtime-overrides.ts` — bus ambient de config; en prod/dev
  registra valores idénticos al bundle (no-op semántico); los únicos
  overrides reales son los sandboxes de test.
- `src/runtime/gateway-catalog.ts` — `syncedCatalog` compartido sin owner.
- `src/runtime/model-runtime.ts` — `runtimePromise` compartido entre
  sesiones; se invalida solo cuando cambia la config.
- `src/session/session-manager.ts` — fachada de re-exports que delega en
  `SessionRegistry` / `TurnRunner` / `SessionQueries`; conserva código propio:
  `runSubagent` y sus helpers, y las instancias de `TurnRunner`/`SessionQueries`.
- `src/transports/http.ts:54-63` — composition root actual: resuelve la
  config, la registra en overrides y publica `runSubagent` en `globalThis`.

## Tarea

1. **`CodingAgentWorkspace`** (nuevo, scope de instancia): constructor que
   recibe el `WorkerRuntimeConfig` ya resuelto (prod/dev: bundle + `.env`;
   test: `createTestWorkerContext()`), **lo congela**, y crea como campos:
   - el catálogo de modelos (sync inicial al arrancar y **refresco en cada
     lectura de modelos**, como hoy — ADR 0010; no "sync una vez");
   - la instancia de `ModelRuntime`;
   - el registro de sesiones como campo privado;
   - absorbe `runSubagent` y sus helpers (se mudan, no se reescriben);
   - las instancias de `TurnRunner` / `SessionQueries` que hoy viven en
     `session-manager.ts`.
   Alcance estricto: **solo traslada lo que ya existe**. El reaper de sesiones
   idle, el guard de Subagent uniforme y el chequeo único `isRunning` quedan
   fuera (spec §Out of scope).
2. **`createCodingAgentWorkspace(config)`** en un archivo propio
   (`src/workspace/` o similar): único punto donde se usa
   `new CodingAgentWorkspace`. La llama el composition root
   (`startHttpTransport`). Regla ESLint `no-restricted-syntax` con scope
   `packages/coding-agent/src/**` que prohíbe `new CodingAgentWorkspace`
   fuera de ese archivo; `tests/**` queda fuera de la regla (los tests
   construyen sus propios workspaces).
3. **Disolver `session-manager.ts`**: los re-exports desaparecen;
   `transports/http.ts` habla directamente con la instancia del workspace.
   El **contrato RPC hacia el chatbot no cambia**: mismos nombres RPC,
   mismos payloads; solo cambia su destino interno. `packages/chatbot`
   importa tipos desde `coding-agent/client` y `coding-agent/protocol` —
   mantener esos exports estables (ver `tests/unit/architecture/public-surface.test.ts`).
4. **Absorber `runtime-overrides.ts`** y borrarlo: la config vive congelada
   en la instancia. Los sandboxes de test que hoy hacen
   `startHttpTransport({ runtimeConfig: ctx.workerConfig })` pasan a
   inyectar su workspace (o config) explícitamente.
5. **ADR nueva en inglés** en `docs/adr/` (siguiente número libre): el estado
   del worker pertenece a una instancia creada una vez al arrancar
   (config congelada, catálogo, ModelRuntime, registro de sesiones,
   `runSubagent`), construida solo vía `createCodingAgentWorkspace`. Se
   escribe en este issue (decisión del grilling).
6. **Alineación de dominio** (vía `domain-modeling`):
   - `CONTEXT.md`: alta del término **Coding Agent Workspace**, con nota que
     aclare que no es el Repository sobre el que trabaja el agente. En la
     entrada Project, "workspace" pasa a estar reservada para
     `Coding Agent Workspace` (hoy figura junto a "repo").
   - `AGENTS.md` (root) y `packages/coding-agent/AGENTS.md`: actualizar la
     sección del coding-agent para resumir la ADR nueva (la parte de
     `extensionFactories` llega con el issue 02; no adelantarla).

## Deletions (criterio de éxito)

- `src/runtime/runtime-overrides.ts`.
- Los 3 hooks de reset (`resetWorkerRuntimeConfigForTests`,
  `resetGatewayCatalogForTests`, `resetModelRuntimeForTests`) y todas sus
  llamadas en tests: los tests crean su propio workspace.
- Los re-exports de `src/session/session-manager.ts` (el archivo se disuelve
  o queda reducido a lo que realmente posea).

## Verificación

- `pnpm --filter coding-agent test:unit`.
- `pnpm verify:fast` al cerrar el issue.
- La regla ESLint nueva dispara (probar con un `new CodingAgentWorkspace`
  fugitivo en un scratch y verlo fallar).

## Out of scope

- Registro de extensiones vía `extensionFactories` (issue 02), collector
  unificado (issue 03), lookup de sesiones (issue 04).
- Cambios al contrato RPC de `transports/http.ts` hacia el chatbot.
- Reaper de sesiones idle, guard de Subagent uniforme, chequeo único
  `isRunning`.
