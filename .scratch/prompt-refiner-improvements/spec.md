# Spec: Endurecimiento del Prompt Refiner y telemetría de ciclo completo

**Status:** borrador — pendiente de revisión y cierre de decisiones (D1–D3) por el operador (2026-12-16)

**Nota (2026-12-28):** los tickets 01 y 02 están implementados y mergeados en `main` (secuenciados por la decisión D5 de `.scratch/coding-agent-session-store/spec.md`); los tickets 03–05 siguen en `needs-triage`.

Origen: auditoría del feature de Prompt Refiner (`packages/chatbot/lib/features/meta-prompt/`) y revisión de trazas/logs de producción y desarrollo realizada el 2026-12-16.

## Problem Statement

La auditoría del Prompt Refiner reveló dos grupos de problemas verificados contra el código y el entorno en ejecución:

### 1. Defectos de diseño en prompts, modos y cableado

| # | Hallazgo | Evidencia |
|---|---|---|
| 1 | Etiquetas XML fantasma (`<original_prompt>`, `<chat_history>`) | `prompts.ts` instruye al modelo a leer `<original_prompt>` y `<chat_history>`, pero `actions.ts` envía texto crudo en `prompt: input` o `messages: modelMessages` como conversación multi-turno real, induciendo al modelo a responder en vez de refinar. |
| 2 | Bug de `mode: "project"` en Chats de Project | `project/[id]/chat/page.tsx:60`, `chat/[id]/page.tsx:48-52` y el Test Chat en `components/project/form.tsx:253` pasan `refinePromptMode: "project"`. En `actions.ts:22-24`, `"project"` ejecuta `refineSystemPrompt`, reescribiendo la pregunta del usuario como si fuera un System Prompt e ignorando `messages`. |
| 3 | Sin historial ni contexto en Coding Agent, Markdown-to-Session y Hub | `agent-code-chat.tsx:233-239` no pasa `messages` (y `refineCodingAgentPrompt` no los acepta); `markdown-to-session-modal.tsx:92-93` omite que se anexará el `.md` y no pasa `status`; `chat-hub.tsx:65-69` no pasa `messages` ni `status`. |
| 4 | Adjuntos invisibles en `refineChatPrompt` | `actions.ts:52` filtra solo `part.type === "text"` y descarta Attachments (`file`, imágenes, `metadata.textFiles`), dejando ciego al refinador cuando el borrador referencia archivos. |
| 5 | Defectos textuales y ejemplos contradictorios en `prompts.ts` | `Rule 3` duplicada (`L7-L8`), errata `turn it as-is` (`L55`), comillas dobles en `Refined: "..."` contradiciendo `RAW TEXT`, ejemplos que inventan requisitos (`cursor-based pagination`, desempate/docstrings en Python), y ausencia de ejemplos en español y de `Keep identifiers verbatim` en modos de chat. |
| 6 | RAG forzado en vacío y sin `title` en `refineSystemPrompt` | `actions.ts:94-102` fuerza `RAG_TOOL` siempre que exista `projectId`, aunque el Project no tenga Documents, y no recibe el título del Project. `systemMetaPrompt` tampoco incluye regla `RAW TEXT`. |
| 7 | Robustez de cliente y validación de ruta | `use-prompt-refiner.ts:35-49` habilita el botón con solo espacios (`!!input.length`) y sobrescribe ediciones hechas mientras carga; `use-generated-text.ts:59-73` no encadena `response.json()` (riesgo de `isLoading` bloqueado); `/api/refine-prompt` no valida el payload. |

### 2. Ausencia total de observabilidad y datos para iterar

| # | Hallazgo | Evidencia |
|---|---|---|
| 8 | 0 registros históricos de prompts originales o refinados | `actions.ts` llama a `inferenceKit.languageModel("reasoning-default")`, que no aplica `wrapWithTracing` (`inference-kit.ts:89-127`). `/api/refine-prompt/route.ts` no abre `runWithTraceContext` ni escribe en DB ni en stdout. El Model Gateway es stateless y OTel (`instrumentation.ts:16`) filtra `/^\/api\/ai/` sin colector activo. |
| 9 | Sin correlación entre `original → refined → final` | Aunque los mensajes finales se persisten en `Message`, `Project.systemPrompt` o sesiones Pi, no hay forma de saber qué mensajes pasaron por el Prompt Refiner ni si el usuario aceptó, editó, deshizo (`Undo`) o abandonó el resultado. |

## Solution

El esfuerzo se divide en dos bloques secuenciales, con 5 tickets independientes y verificables:

### Bloque 1 — Corrección y endurecimiento del Prompt Refiner (tickets 01–02)

1. **Separación limpia de modos (`RefinePromptMode`)**:
   - `"chat"`: refinado de mensajes de usuario en Chat normal, Project Chat, Test Chat y Hub.
   - `"coding-agent"`: refinado de instrucciones para Coding Agent Session (tanto turno inicial como continuación, más soporte de prefijo en `MarkdownToSessionModal`).
   - `"system-prompt"`: exclusivo del editor de System Prompt del Project (`useHandleProjectForm`), sustituyendo el uso ambiguo de `"project"`.
2. **Encuadre XML real y limpieza de `prompts.ts`**:
   - Enviar `<chat_history>` y `<original_prompt>` reales desde `actions.ts` en lugar de turnos conversacionales crudos.
   - Corregir `Rule 3` duplicada, errata `turn it as-is`, comillas en ejemplos, ejemplos que inventan requisitos y añadir ejemplos en español + preservación verbatim de identificadores y bloques de código.
   - Exportar un mapa `PROMPT_VERSIONS` (identificador corto por template) para etiquetar cada refinado.
3. **Contexto relevante en todas las superficies y endurecimiento del cliente**:
   - Pasar un extracto acotado del historial de mensajes en `AgentCodeChat` y `ChatHub`, y metadatos de contexto (`hasAttachedDocument` en `MarkdownToSessionModal`, lista resumida de nombres/tipos de Attachments en `refineChatPrompt`, `projectTitle` en `refineSystemPrompt`).
   - En `refineSystemPrompt`, comprobar si el Project tiene Documents antes de forzar `RAG_TOOL`.
   - Corregir `input.trim()`, cancelación/descarte de respuestas obsoletas en `usePromptRefiner`, cadena de promesas en `useGeneratedText` y validación Zod en `/api/refine-prompt`.

### Bloque 2 — Trazabilidad y recopilación de `(original, refined, final)` (tickets 03–05)

1. **Trazado LLM + persistencia estructurada (`PromptRefinement`)**:
   - Cambiar `actions.ts` a `inferenceKit.createAgentModel("reasoning-default")` y envolver `/api/refine-prompt` en `runWithTraceContext` para capturar trazas LLM completas (incluyendo razonamiento y tool calls de RAG) cuando `traceEnabled` esté activo.
   - Crear tabla `PromptRefinement` en PostgreSQL (migración Drizzle) donde `POST /api/refine-prompt` inserta cada refinado (escritura *best-effort*: un fallo de telemetría nunca rompe el refinado) y devuelve `{ text, refinementId }`.
   - Campos iniciales: `id`, `userId`, `mode`, `promptVariant` (`initial` | `continuation` | `coding-agent-initial` | `coding-agent-continuation` | `system-prompt`), `surface`, `promptVersion`, `modelId`, `originalPrompt`, `refinedPrompt`, `historyTurnCount`, `latencyMs`, `inputTokens`, `outputTokens`, `parentRefinementId`, `createdAt`.
2. **Correlación de desenlace (`PATCH /api/refine-prompt/[id]/outcome`)**:
   - Un único endpoint autenticado y acotado por `userId` actualiza la fila con el desenlace real cuando el usuario envía o pulsa `Undo`: `outcome` (`accepted` | `edited` | `undone_sent` | `undone` | `abandoned`), `finalPrompt`, `editDistance`, `editRatio`, `targetChatId` / `targetSessionId` / `targetProjectId`, `resolvedAt`.
   - Desacoplado de las rutas de chat y del protocolo AG-UI del Coding Agent Worker: cubre las 5 superficies (`Chat`, `AgentCodeChat`, `MarkdownToSessionModal`, `ProjectForm`, `ChatHub`) capturando el borrador limpio del usuario *antes* de anexar `/skill:`, comentarios de File Browser o el cuerpo del archivo `.md`.
3. **Análisis y puente a evals**:
   - Script de inspección sobre `PromptRefinement` que calcula métricas por `mode` / `promptVersion` (tasa de aceptación directa, tasa de edición, tasa de `Undo`, ratio de edición medio, latencia p50/p95) y exporta muestras para `packages/chatbot/evals/`.

## Decisiones abiertas para el operador

- **D1 — Modelo del Prompt Refiner**: Hoy usa `reasoning-default` (`GLM 5.3` con `reasoning_effort: "medium"`). ¿Mantener `reasoning-default` durante este esfuerzo y evaluar un Default Model Contract más rápido (`flash-default` / `fast-default`) una vez haya datos de latencia y calidad en `PromptRefinement`?
  - *Propuesta*: Mantener `reasoning-default` ahora y decidir con datos del ticket 05.
- **D2 — Registro en Temporary Chat / Test Chat / Hub**: Cuando `preventChatPersistence` es `true`, ¿debe omitirse la inserción en `PromptRefinement` (respetando la semántica de Temporary Chat en `CONTEXT.md`) o registrarse igualmente como telemetría anónima del refinador?
  - *Propuesta*: Respetar `preventChatPersistence` (no persistir filas en `PromptRefinement` desde Temporary Chat / Test Chat, sí en Chat persistido, Coding Agent Session y Project Form; en Hub solo si el operador decide incluirlo).
- **D3 — Retención y alcance de datos en `PromptRefinement`**: Guardar solo `(originalPrompt, refinedPrompt, finalPrompt)` + `historyTurnCount` y metadatos, sin duplicar el historial completo ni contenidos de Attachments.
  - *Propuesta*: Aprobar este alcance acotado.

## Issues

- `issues/01-fix-modes-xml-framing-and-prompts.md`
- `issues/02-context-awareness-and-client-hardening.md`
- `issues/03-tracing-and-refinement-persistence.md`
- `issues/04-final-prompt-outcome-correlation.md`
- `issues/05-eval-export-and-metrics.md`

## Out of scope

- Streaming carácter a carácter de la respuesta del Prompt Refiner (se mantiene respuesta JSON en `generateText`).
- Cambio del Default Model Contract en el Model Gateway (queda supeditado a D1 y a métricas reales).
- UI de analítica o panel de métricas dentro de la app web (el ticket 05 provee un script CLI de inspección).
- Reconstrucción retroactiva de refinados pasados (inviable: no existen registros históricos).

## Deploy

- Todos los tickets tocan únicamente `packages/chatbot` (no modifican `packages/coding-agent` ni `packages/model-gateway`).
- El ticket 03 añade una migración Drizzle de PostgreSQL: requiere aplicar la migración en el Production Environment antes del rebuild.
- El despliegue en producción requiere `pnpm preview` con rebuild (~1–2 min de parada, previa aprobación explícita del operador).
