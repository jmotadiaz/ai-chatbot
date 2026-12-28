# 01: Corregir modos del Prompt Refiner, encuadre XML y calidad de prompts

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)

**Blocked by:** ninguno

**What to build:** corregir la confusión del modo `"project"`, alinear el formato real que envía `actions.ts` con las etiquetas XML que declaran los prompts, depurar los errores y contradicciones de `prompts.ts`, y añadir validación de entrada en `POST /api/refine-prompt`.

### Cambios requeridos

- [x] **Separar `RefinePromptMode`** (`packages/chatbot/lib/features/meta-prompt/types.ts`):
  - Definir `"chat" | "coding-agent" | "system-prompt"`.
  - Actualizar `use-handle-project-form.ts` para usar `mode: "system-prompt"`.
  - Corregir `app/(chat)/project/[id]/chat/page.tsx:60`, `app/(chat)/chat/[id]/page.tsx:51` y `components/project/form.tsx:253` (Test Chat) para que, cuando `project.hasPromptRefiner` sea `true`, pasen `refinePromptMode: "chat"` en lugar de `"project"`.
  - Mantener compatibilidad transitoria o validar estrictamente en la ruta (ningún otro consumidor usa `"project"`).
- [x] **Encuadre XML real en `actions.ts`**:
  - En `refineCodingAgentPrompt` y `refineSystemPrompt`, envolver el texto del usuario en `<original_prompt>...</original_prompt>` (escapando o saneando ocurrencias literales del tag de cierre si aparecen).
  - En `refineChatPrompt`, construir un único mensaje `user` que incluya `<chat_history>` (resumen/turnos formateados con rol, solo cuando `messages.length > 0`) y `<original_prompt>...</original_prompt>`, en lugar de enviar `messages` como conversación multi-turno abierta.
- [x] **Revisión y limpieza de `prompts.ts`**:
  - Corregir `Rule 3` duplicada en `metaPromptOutputFormat` (renumerar 1–5 con formato uniforme).
  - Corregir errata `turn it as-is` → `return it as-is` en `continuationMetaPrompt`.
  - Eliminar comillas dobles envolviendo `Refined:` en todos los `<example>` para no contradecir `RAW TEXT`.
  - Corregir los ejemplos contradictorios:
    - `continuationMetaPrompt`: quitar la invención `cursor-based` en el ejemplo de paginación.
    - `initialMetaPrompt`: sustituir el ejemplo de Python para no inventar reglas de desempate/docstrings no pedidos, y añadir un ejemplo de pregunta directa convertida en petición (reforzando `NO ANSWERS`).
    - `codingAgentMetaPrompt`: ajustar el ejemplo de bug corto para respetar `Proportional refinement`.
  - Añadir al menos un ejemplo en español en `initialMetaPrompt` y `continuationMetaPrompt` y la regla `Keep identifiers/code verbatim`.
  - Reescribir `NO ANSWERS` de forma operable (en lugar de "discard it and generate again", indicar explícitamente no responder preguntas ni depurar código del `<original_prompt>`).
  - Añadir regla explícita `RAW TEXT` (sin bloques ` ``` `) en `systemMetaPrompt`.
  - Exportar `PROMPT_VERSIONS` (constante por variante de prompt) para preparar la telemetría del ticket 03.
- [x] **Validación en `POST /api/refine-prompt`**:
  - Validar el body con Zod (`input.trim().length > 0`, `mode` válido, tipos correctos); responder `400` con JSON de error si falta texto o es inválido.
- [x] **Pruebas unitarias**:
  - Ampliar `packages/chatbot/tests/unit/meta-prompt/refine-prompt-route.test.ts` (a través de `setupGatewayHarness`, ADR 0013) para verificar:
    - rechazo `400` con input vacío o solo espacios;
    - envío real de `<original_prompt>` (y `<chat_history>` cuando hay `messages`) en el payload recibido por el Mock Model Gateway;
    - dispatch correcto para `"chat"` (inicial y continuación), `"coding-agent"` y `"system-prompt"`.
  - Añadir prueba de que Project Chat / Test Chat con `hasPromptRefiner: true` usa `mode: "chat"` y no `system-prompt`.
- [x] `pnpm --filter chatbot test:unit` y `pnpm verify:fast` en verde.

## Comments
