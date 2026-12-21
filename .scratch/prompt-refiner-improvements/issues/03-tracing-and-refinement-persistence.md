# 03: Trazado LLM y persistencia de refinados (`PromptRefinement`)

**Status:** needs-triage

**Blocked by:** 01

**Decisiones previas:** requiere confirmar **D2** (comportamiento con `preventChatPersistence`) y **D3** (alcance de campos almacenados) en `spec.md`.

**What to build:** eliminar el punto ciego de observabilidad del Prompt Refiner habilitando trazado en `packages/tracing` y persistiendo cada ejecución en una nueva tabla PostgreSQL `PromptRefinement` que capture `(originalPrompt, refinedPrompt)` y sus metadatos, devolviendo `refinementId` al cliente.

### Cambios requeridos

- [ ] **Trazado LLM en `packages/tracing`**:
  - En `packages/chatbot/lib/features/meta-prompt/actions.ts`, reemplazar `inferenceKit.languageModel("reasoning-default")` por `inferenceKit.createAgentModel("reasoning-default")` para envolver las llamadas con `wrapWithTracing` cuando `traceEnabled` esté activo.
  - En `packages/chatbot/app/(chat)/api/refine-prompt/route.ts`, envolver la llamada en `runWithTraceContext({ runId, requestId, stepIndex: 0, userId, agent: "prompt-refiner", modelKey: "reasoning-default" }, ...)` y exponer `X-Trace-Run-Id` / `X-Trace-Request-Id` como hace `api/chat/route.ts`.
- [ ] **Esquema y migración Drizzle (`PromptRefinement`)**:
  - Añadir tabla `PromptRefinement` en `packages/chatbot/lib/infrastructure/db/schema.ts` y generar su migración (`pnpm db:generate`):
    - `id` (`uuid`, PK, `defaultRandom`)
    - `userId` (`uuid`, FK a `User.id`, `onDelete: "cascade"`)
    - `mode` (`varchar`, `"chat" | "coding-agent" | "system-prompt"`)
    - `promptVariant` (`varchar`, p. ej. `"chat-initial"`, `"chat-continuation"`, `"coding-agent-initial"`, `"coding-agent-continuation"`, `"system-prompt"`)
    - `surface` (`varchar`, `"chat" | "project-chat" | "coding-agent" | "markdown-to-session" | "project-form" | "chat-hub"`)
    - `promptVersion` (`varchar`, tomado de `PROMPT_VERSIONS`)
    - `modelId` (`varchar`)
    - `originalPrompt` (`text`)
    - `refinedPrompt` (`text`)
    - `historyTurnCount` (`integer`, default `0`)
    - `latencyMs` (`integer`)
    - `inputTokens` (`integer`, nullable)
    - `outputTokens` (`integer`, nullable)
    - `parentRefinementId` (`uuid`, nullable, autoreferencia para re-refinados en cadena)
    - `outcome` (`varchar`, default `"abandoned"`, valores: `"accepted" | "edited" | "undone_sent" | "undone" | "abandoned"`)
    - `finalPrompt` (`text`, nullable)
    - `editDistance` (`integer`, nullable)
    - `editRatio` (`real`, nullable)
    - `targetChatId` / `targetSessionId` / `targetProjectId` (`varchar`/`uuid`, nullable)
    - `createdAt` (`timestamp with timezone`, `defaultNow`)
    - `resolvedAt` (`timestamp with timezone`, nullable)
  - Índices en `(userId, createdAt)` y `(mode, promptVersion, createdAt)`.
- [ ] **Capa de persistencia best-effort y respuesta de la ruta**:
  - `refinePrompt` devuelve `{ text, promptVariant, promptVersion, modelId, latencyMs, usage }`.
  - `POST /api/refine-prompt` acepta metadatos opcionales `surface`, `parentRefinementId`, `preventPersistence` (según D2), inserta la fila en `PromptRefinement` (si la escritura falla, loguea el error y **no** hace fallar el refinado), y responde `{ text, refinementId }`.
- [ ] **Pruebas unitarias e integración con `setupTestDb` (PGlite)**:
  - Verificar en `refine-prompt-route.test.ts` que la llamada inserta la fila con `originalPrompt`, `refinedPrompt`, `promptVariant`, `promptVersion`, `latencyMs` y devuelve `refinementId`.
  - Verificar que si la DB falla al insertar, la ruta sigue devolviendo `200` con `{ text }` (degradación segura).
  - Verificar que `chat-composer-wiring.test.tsx` sigue pasando sin regresiones.
- [ ] `pnpm verify:fast` y `pnpm build:verify` en verde.

## Comments
