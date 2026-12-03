# 04 · File lookup con scope puro de directorio (retirar el fallback al host)

Status: ready-for-agent
Blocked by: (none — autónoma del código de 01–03)

> ⚠️ Toca estado de producción: la copia de sesiones requiere la aprobación
> del operador. Aprobación registrada en el grilling del 2026-12-03
> (spec §Comments: "Decisión del operador: copiar esas 26, verificar en prod y
> eliminar el fallback, con enmienda de la ADR"). **No se ejecuta como
> hotfix**: la copia y la verificación preceden al cambio de código, y el
> deploy queda en manos del operador.

> Nota posterior (orquestador, 2026-12-04): la copia ya se ejecutó con la
> aprobación registrada arriba — 23 sesiones (recuento vivo; la spec decía 26),
> `cp -p` por scope dir, sha256 verificada contra el origen, y `findSessionFile`
> las resuelve desde el `agentDir` de prod (script `/tmp/verify-session-copy.ts`,
> 5/5 casos OK). Pendiente para el operador: spot-check en la UI de prod tras el
> deploy. El implementador de este ticket ya NO copia nada: solo código, tests y
> ADR-0002.

Fuente: `.scratch/coding-agent-workspace/spec.md` — §Problem Statement 4,
§Solution punto 4, §Alineación de dominio (ADR-0002).

## Evidencia

`src/session/session-file-lookup.ts` (fallback en `findSessionFile`): cuando
el `agentDir` configurado es aislado (`.pi-prod`/`.pi-dev`), añade dos
fallbacks hardcodeados: `~/.pi/agent` del host y
`~/coding-agent/sessions`. Mientras existan, todo Entorno depende de
directorios del host para encontrar sesiones históricas.

Recuento verificado el 2026-12-04 (por sessionId, como busca
`findSessionFileName`): de las 759 sesiones de `~/.pi/agent/sessions`,
**23** no existen en `packages/coding-agent/.pi-prod/agent/sessions` (la más
reciente del 2026-09-08; la spec hablaba de 26 — el número se recalcula en
vivo). Lista actual en `/tmp/missing-session-ids.txt`. Sin subagents en el
histórico del host.

## Tarea

1. **Copiar** al `agentDir` de prod (`packages/coding-agent/.pi-prod/agent/sessions`,
   scope que corresponda por `scopePath`) las sesiones del histórico del host
   que falten. Recalcular la lista en vivo (comando en §Receta) — no confiar
   en el número de la spec. Copia literal (`cp`), preservando el nombre
   `<timestamp>_<sessionId>.jsonl`.
2. **Verificar** que cada copia es byte-idéntica (sha256 contra el origen) y
   que el lookup la resuelve desde el `agentDir` de prod (vía
   `findSessionFile` apuntando al agentDir de prod, read-only). La
   verificación "se abren" en el servicio real la hace el operador tras el
   deploy (spot-check en la UI de prod de una de las sesiones copiadas) —
   dejarlo anotado en Comments.
3. **Eliminar el fallback** en `session-file-lookup.ts`: el lookup falla
   cerrado dentro del `agentDir` del Entorno activo. `resolveSessionDir` y el
   resto del módulo no cambian.
4. **Enmendar ADR-0002** (`docs/adr/0002-*.md`): hoy conserva el histórico de
   prod en `~/.pi/agent`; pasa a decir que el histórico vive en el directorio
   del Entorno (`.pi-prod/agent/sessions`), que la copia ya se hizo (fecha,
   nº de sesiones) y que copiar sesiones de producción requiere la
   aprobación explícita del operador.

### Receta (lista en vivo)

```bash
prod_dir=packages/coding-agent/.pi-prod/agent/sessions
comm -23 \
  <(cd ~/.pi/agent/sessions && find . -type f -name "*.jsonl" | sed 's|.*/||;s|^[^_]*_||;s|\.jsonl$||' | sort -u) \
  <(cd $prod_dir && find . -type f -name "*.jsonl" | sed 's|.*/||;s|^[^_]*_||;s|\.jsonl$||' | sort -u)
```

## Deletions (criterio de éxito)

- El bloque de fallback de `findSessionFile` (los dos directorios del host).

## Verificación

- `pnpm --filter coding-agent test:unit` (incluye
  `tests/unit/sessions/session-file-lookup-disk.test.ts`, que hoy cubre el
  fallback — sus casos de fallback migran a asertar el fallo cerrado).
- `pnpm verify:fast` al cerrar el issue.
- Tras el deploy (operador): spot-check en la UI de prod de una sesión
  copiada.

## Out of scope

- Los otros fallbacks de resolución de paths (`resolveCodingAgentDir` etc.) —
  solo el lookup de archivos de sesión.

## Comments

- The pending production spot-check (open one copied session in the prod UI
  after deploy) is noted in the ADR-0002 amendment and remains with the
  operator; this ticket does not perform it.
