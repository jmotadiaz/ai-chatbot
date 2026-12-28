# 02: Contexto en todas las superficies y endurecimiento del cliente

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)

**Blocked by:** 01

**What to build:** dotar al Prompt Refiner del contexto conversacional y de superficie que hoy pierde (`Coding Agent`, `MarkdownToSessionModal`, `ChatHub`, Attachments en Chat y documentos/título en `system-prompt`), y corregir los fallos de concurrencia y estado en los hooks de cliente.

### Cambios requeridos

- [x] **Historial en `coding-agent` (`AgentCodeChat`)**:
  - Añadir variante `codingAgentContinuationMetaPrompt` en `prompts.ts` (mismas reglas de no inventar requisitos y preservar identificadores verbatim, más resolución de referencias respecto a `<chat_history>`).
  - Permitir que `refineCodingAgentPrompt` reciba `messages` (historial resumido de los últimos N turnos de texto de la Coding Agent Session, excluyendo payloads grandes de herramientas) y seleccione inicial vs continuación.
  - Pasar los mensajes de la sesión desde `components/code/agent-code-chat.tsx` a `usePromptRefiner`.
- [x] **Contexto de `MarkdownToSessionModal` y `ChatHub`**:
  - En `markdown-to-session-modal.tsx`, pasar contexto ligero (p. ej. `contextHint` indicando que el archivo Markdown se anexará como cuerpo del prompt, sin enviar el archivo entero) y pasar `status` (`isConverting ? "submitted" : undefined`).
  - En `components/chat/hub/chat-hub.tsx`, pasar `status` (`hub.isSubmitting ? "submitted" : undefined`) y el historial común (si ya existen turnos enviados) a `usePromptRefiner`.
- [x] **Visibilidad de Attachments en `refineChatPrompt`**:
  - En `actions.ts`, cuando un mensaje (o el borrador actual) contenga partes no textuales (`file`, imágenes) o `metadata.textFiles`, incluir un marcador compacto en el contexto (p. ej. `[Attached: filename.pdf (application/pdf)]`) en lugar de descartar silenciosamente esas partes y dejar mensajes vacíos.
- [x] **Optimizar RAG y contexto en `refineSystemPrompt`**:
  - Antes de forzar `RAG_TOOL` en `prepareStep`, comprobar con una consulta ligera si el Project realmente tiene Documents asociados; si tiene 0 Documents, no activar ni forzar `RAG_TOOL` (evita una llamada LLM extra y una búsqueda vacía).
  - Pasar `projectTitle` opcional desde `use-handle-project-form.ts` para dar contexto al `systemMetaPrompt` cuando el usuario parte de una descripción breve.
- [x] **Endurecimiento de hooks de cliente**:
  - En `packages/chatbot/lib/features/meta-prompt/hooks/use-prompt-refiner.ts`:
    - Deshabilitar refinado cuando `!input.trim().length` (y actualizar los botones en `chat.tsx`, `agent-code-chat.tsx`, `markdown-to-session-modal.tsx`, `chat-hub.tsx`).
    - Proteger contra respuestas obsoletas: si el usuario modificó el `input` mientras la petición estaba en vuelo (o envió el mensaje), descartar el resultado tardío o no sobrescribir su edición.
  - En `packages/chatbot/lib/utils/hooks/use-generated-text.ts`:
    - Retornar la promesa de `response.json()` dentro del `.then(...)` (o migrar a `async/await` + `try/catch/finally`) para que cualquier fallo de red o parseo restaure `isLoading = false` y dispare el `toast.error`.
- [x] **Pruebas unitarias**:
  - Actualizar `tests/unit/meta-prompt/prompt-refiner-hook.test.tsx` (espacios en blanco, edición concurrente durante carga, error de parseo JSON).
  - Ampliar `tests/unit/meta-prompt/refine-prompt-route.test.ts` (continuación en `coding-agent`, marcador de Attachments, `system-prompt` sin Documents evitando llamada a RAG, `projectTitle`).
  - Verificar que `tests/unit/chat/composer/chat-composer-wiring.test.tsx` y los tests de `agent-code` siguen en verde.
- [x] `pnpm verify:fast` en verde.

## Comments
