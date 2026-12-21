# 05: Script de métricas y exportación de casos de eval para el Prompt Refiner

**Status:** needs-triage

**Blocked by:** 04

**What to build:** herramienta de lectura sobre `PromptRefinement` para evaluar empíricamente el rendimiento de cada versión del meta prompt y alimentar iteraciones futuras (incluyendo la evaluación de D1 sobre el modelo) mediante casos reales en `packages/chatbot/evals/`.

### Cambios requeridos

- [ ] **Script CLI de reporte (`packages/chatbot/scripts/prompt-refiner-report.ts` o equivalente)**:
  - Acepta `--env=dev|prod` (vía `packages/config`, sin leer `.env` manualmente ni mutar `process.env`, solo consultas `SELECT` de lectura), `--since=<ISO|7d|30d>`, `--mode=<mode>` y `--version=<promptVersion>`.
  - Imprime resumen tabular agrupado por `(mode, promptVariant, promptVersion, modelId)`:
    - Total de refinados, distribución de `outcome` (`accepted`, `edited`, `undone_sent`, `undone`, `abandoned`).
    - Tasa de aceptación directa (`accepted / submitted`) y tasa de rechazo (`(undone + undone_sent) / total`).
    - `editRatio` medio y p50/p90 en casos `edited`.
    - Latencia p50/p95 (`latencyMs`) y tokens medios (`inputTokens`, `outputTokens`).
- [ ] **Modo de exportación de dataset (`--export-evals <path>`)**:
  - Exporta pares/triplas `(originalPrompt, refinedPrompt, finalPrompt, outcome, mode, promptVariant)` en JSONL filtrables por `outcome` (especialmente casos `edited` y `undone_sent`, que contienen la señal más valiosa de mejora) con truncado/redacción opcional de patrones obvios de secretos.
- [ ] **Documentación mínima**:
  - Añadir breve sección en `packages/chatbot/evals/README.md` explicando cómo generar el reporte y exportar casos reales para iterar los prompts de `packages/chatbot/lib/features/meta-prompt/prompts.ts`.
- [ ] **Pruebas unitarias**:
  - Tests con `setupTestDb` verificando agregación de métricas (tasas, percentiles, agrupación por `promptVersion`) y formato de exportación JSONL.
- [ ] `pnpm verify:fast` en verde.

## Comments
