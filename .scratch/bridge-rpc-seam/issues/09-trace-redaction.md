# 09: Redacción de traces del worker (previews de prompt/modelo en `debug.*`)

**What to build:** los logs de depuración `debug.agent_state` y `debug.prompt_bootstrap_before`
de `turn-runner.ts` (`:614-630`) escriben al JSONL de traces contenido sensible: `promptPreview`
(primeros 300 chars del prompt ya expandido — en un `.prompty` incluye los valores renderizados
del usuario), `systemPromptPreviewBefore`, y detalles de modelo (`baseUrl`, `compat`). El
operador decide por preview redactado o eliminación completa de los logs de depuración.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Relevar los payloads completos de ambos logs (y cualquier otro `debug.*` del worker con
  contenido de prompt/valores) y listar qué campos son contenido de usuario.
- [ ] Decisión aplicada (2026-11-20, opción (b) agresiva): eliminar los tres portadores de
  contenido — `promptPreview`, `systemPromptPreviewBefore`, `appendSystemPrompt` — del corpus
  de traces del worker. Los campos estructurales (`systemPromptLengthBefore`, `promptLength`,
  `skillCount`, `extensionCount`, `skillPaths`) se conservan, idealmente plegados al summary
  existente del stream en vez de un evento `debug.*` aparte; si se pliegan, el evento
  `debug.*` desaparece.
- [ ] Verificar que los summarize de RPC ya redactan (`summarizeRpcParams` /
  `summarizeWorkerRpcParams` reducen `resolvePrompt` a `{keys, sessionId, hasTraceRunId}` —
  confirmado en la profundización; si el grep revela otro path que filtre `values`, incluirlo).
- [ ] Test que fije la redacción: un prompt con marcadores reconocibles no aparece en el sink de
  traces tras un `sendPrompt`.
- [ ] `pnpm --filter coding-agent test:unit` y `pnpm verify:fast` en verde.

## Comments

### 2026-11-20 — decisión del operador: opción (b) agresiva

La fuga (contenido de prompt y composición interna en las traces del worker, donde por diseño
no hay middleware de LLM y el vocabulario esperado es conteos/longitudes) se elimina sí o sí:
fuera `promptPreview`, `systemPromptPreviewBefore` y `appendSystemPrompt`. El diagnóstico
estructural (conteos, `skillPaths`) se conserva — posiblemente plegado al summary del stream —
por el trabajo vivo de purga-skills.
