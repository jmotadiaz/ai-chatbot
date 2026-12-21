# 04: Correlación del prompt final enviado (`PATCH /api/refine-prompt/[id]/outcome`)

**Status:** needs-triage

**Blocked by:** 02, 03

**Decisiones previas:** requiere **D2** cerrada en `spec.md`.

**What to build:** capturar el desenlace real de cada refinado (`accepted`, `edited`, `undone_sent`, `undone`) y el texto del prompt finalmente enviado por el usuario en las cinco superficies donde vive el Prompt Refiner, sin alterar el protocolo del Coding Agent Worker ni las rutas de chat.

### Cambios requeridos

- [ ] **Endpoint `PATCH /api/refine-prompt/[id]/outcome`**:
  - Autenticado con `withAuth` (verifica propiedad `userId` sobre la fila `PromptRefinement`, devuelve `404` si no existe o pertenece a otro usuario).
  - Valida body con Zod: `{ outcome: "submitted" | "undone", finalPrompt?: string, undoneBeforeSubmit?: boolean, targetChatId?: string, targetSessionId?: string, targetProjectId?: string }`.
  - En el servidor clasifica el `outcome` definitivo comparando `finalPrompt` con `refinedPrompt` y `originalPrompt`:
    - `undone` (pulsó *Undo* sin haber enviado todavía);
    - `undone_sent` (pulsó *Undo* y envió el prompt);
    - `accepted` (`finalPrompt.trim() === refinedPrompt.trim()` sin *Undo*);
    - `edited` (`finalPrompt.trim() !== refinedPrompt.trim()` sin *Undo*).
  - Calcula `editDistance` (Levenshtein acotado o diff por tokens/caracteres) y `editRatio` (`0.0` = sin cambios, `1.0` = reescrito por completo) y guarda `finalPrompt` + `resolvedAt`.
- [ ] **Estado de correlación en `usePromptRefiner`**:
  - Guardar `{ refinementId, refinedText, undone }` cuando llega `{ text, refinementId }`.
  - Si el usuario vuelve a pulsar *Refine* sobre un texto recién refinado, enviar el `refinementId` anterior como `parentRefinementId` en la nueva llamada.
  - Al pulsar `undo()`, marcar `undone = true` y emitir `PATCH` fire-and-forget (`keepalive: true`) con `outcome: "undone"`.
  - Exponer `reportSubmission(finalDraftText: string, targets?: { chatId?: string; sessionId?: string; projectId?: string })`: envía `PATCH` fire-and-forget (`keepalive: true`) con el texto final limpio y limpia el estado de refinado activo.
- [ ] **Cableado en las 5 superficies**:
  - `components/chat/chat.tsx` (Chat normal, Project Chat y Test Chat): llamar a `reportSubmission(input, { chatId, projectId })` en el submit (respetando `preventChatPersistence` según D2).
  - `components/code/agent-code-chat.tsx`: llamar a `reportSubmission(input, { sessionId })` en `handleSubmit` y `handleFollowUp` usando el borrador limpio `input` **antes** de `serializeComments` y `prependSkillCommands`.
  - `components/code/markdown-to-session-modal.tsx`: llamar a `reportSubmission(prefix.trim(), { sessionId: createdSession.sessionId })` usando `prefix` limpio (sin el cuerpo del `.md` ni `/skill:`).
  - `lib/features/project/hooks/use-handle-project-form.ts`: llamar a `reportSubmission(systemPrompt, { projectId: project.id })` al guardar el Project con éxito.
  - `components/chat/hub/chat-hub.tsx`: llamar a `reportSubmission(hub.input)` en el submit del Hub (si aplica según D2).
- [ ] **Pruebas unitarias e integración**:
  - Pruebas de ruta `PATCH /api/refine-prompt/[id]/outcome` con `setupTestDb`: autorización (401/404 ajeno), clasificación `accepted` / `edited` / `undone` / `undone_sent`, cálculo de `editRatio`, actualización de `resolvedAt`.
  - Pruebas en `prompt-refiner-hook.test.tsx`: flujo refine → submit sin editar, refine → editar → submit, refine → undo → submit, y re-refinado en cadena (`parentRefinementId`).
  - Pruebas en los tests existentes de `agent-code-chat` y `chat-composer-wiring` asegurando que `reportSubmission` recibe el borrador limpio (sin skills/comentarios).
- [ ] `pnpm verify:fast` en verde.

## Comments
