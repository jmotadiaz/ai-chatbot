# 02 · Extensiones first-party en-proceso (`extensionFactories`)

Status: ready-for-agent
Blocked by: 01

Fuente: `.scratch/coding-agent-workspace/spec.md` — §Problem Statement 3,
§Solution punto 2, §Out of scope (paquetes externos se quedan en jiti).

## Evidencia

Las 5 extensiones first-party (`extensions/subagent`, `artifacts`, `codegraph`,
`commit-attribution`, `rtk`) se registran como **rutas** vía
`additionalExtensionPaths`, y Pi las carga con **jiti** — un grafo de módulos
separado del worker. Consecuencias actuales:

- `src/subagent/subagent-bridge.ts`: el worker publica `runSubagent` en
  `globalThis` vía `Symbol.for` y la extensión lo resuelve en cada llamada —
  contrabando entre runtimes, documentado como tal en el archivo.
- La extensión `artifacts` corre con `overrides` vacío: la inyección del
  `artifactsDir` del sandbox de test se rompe ("el otro universo").
- La extensión `subagent` recibe `models=[]`: no ve el catálogo sincronizado.

API verificada: `DefaultResourceLoader({ extensionFactories })` del SDK de Pi
(`pi-coding-agent@0.85.1`, `docs/sdk.md` §Extensions). Las notas de
exploración del effort están en `/tmp/coding-agent-workspace-notes/`
(mapeo de la API del SDK y del registro actual).

## Tarea

1. Registrar las 5 extensiones first-party como **factories dentro del código
   del worker** vía `DefaultResourceLoader({ extensionFactories })`, con
   nombre (`InlineExtension` o el mecanismo equivalente del SDK) para que el
   arranque las liste legibles.
2. Cada factory es una **clausura creada en el boot que captura el
   workspace** (issue 01): las extensiones reciben los paths (`artifactsDir`,
   `agentDir`, … del sandbox activo) y los modelos sincronizados **por
   inyección**, no por globals ni overrides.
3. La lista de factories se ensambla **por sesión**: las sesiones de Subagent
   no cargan la extensión `subagent`.
4. Los **paquetes externos** conservan `additionalExtensionPaths` (jiti
   deliberado para ellos) — no moverlos.
5. `AGENTS.md` (root) y `packages/coding-agent/AGENTS.md`: actualizar la
   sección del coding-agent — extensiones first-party se registran vía
   `extensionFactories`; los paquetes externos conservan
   `additionalExtensionPaths`.
6. `CONTEXT.md`: retirar la entrada `Subagent Bridge` del glosario (queda
   obsoleta al eliminar el puente).

## Deletions (criterio de éxito)

- `src/subagent/subagent-bridge.ts` — el puente `globalThis` deja de tener
  abismo que cruzar.
- `setSubagentRunner(runSubagent)` en el composition root
  (`src/transports/http.ts`).

## Verificación

- `pnpm --filter coding-agent test:unit`; los tests de extensiones
  (`tests/unit/extensions/subagent-extension.test.ts`,
  `tests/unit/artifacts/*`) pasan contra la vía en-proceso.
- `pnpm verify:fast` al cerrar el issue.

## Out of scope

- El collector unificado (issue 03) — este issue no toca
  `subagent-collector.ts` más allá de lo que el registro en-proceso exija.
- Mover las extensiones de paquetes externos a `extensionFactories`.
