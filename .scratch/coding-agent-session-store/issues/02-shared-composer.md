# 02: Composer compartido entre el chat y el modal Markdown-to-Session

**What to build:** un único módulo `CodingAgentComposer` (shell controlado) que usan
`AgentCodeChat` y `MarkdownToSessionModal`, eliminando el cableado duplicado de chips de Skill,
modal de Prompty, Prompt Refiner y controles de envío.

- [x] El composer recibe el borrador controlado (texto y skills seleccionadas con sus setters) y
      posee el shell: `Textarea` con `SkillChip` líderes, `SkillsControl` (+ `PromptFormModal`
      interno), botones Undo/Refine del Prompt Refiner, botón de envío con estado de
      bloqueo/carga y `isLoadingRefinedPrompt` propagado a `Textarea`.
- [x] Contrato de props agrupado (evitar ~20 props planas): `capabilities`, `refiner`
      (`isLoading`, `hasPreviousMessage`, `onRefine`, `onUndo`), `attachments?` (`files`,
      `setFiles`, `onPasteFiles`), `leadingControls?` (slot para `ReasoningControl` y
      `AttachmentsControl` en el chat) y `secondaryAction?` (slot para queue follow-up). Sin
      `attachments`, el composer no pasa props de adjuntos a `Textarea`.
- [x] `AgentCodeChat` conserva fuera del composer: lógica de submit (`buildUserContent`,
      serialización de Response Comments, guarda mid-turn), parked draft y banner del Message
      Edit, chip de Pending Message y sus acciones. Su comportamiento visible no cambia.
- [x] `MarkdownToSessionModal` adopta el shell sin `attachments`/`leadingControls`/
      `secondaryAction` (corrigiendo de paso la omisión actual de `isLoadingRefinedPrompt` en su
      `Textarea`) y mantiene su `fetch("/api/agent/code/models")` para el `ModelPickerSelector`,
      ya que `SessionCapabilitiesData` solo expone el `modelId` actual y no el catálogo completo.
- [x] Tests: las suites `agent-code-chat-*` y `markdown-to-session-modal` pasan; una suite del
      composer con props cubre chips, refiner deshabilitado, submit bloqueado y modal de Prompty
      sin montar el chat entero.

Fuera de alcance: `FileBrowserProvider` y los Response Comments (candidato 2); el composer solo
sigue recibiendo `pendingComments` como hasta hoy vía el padre.

**Blocked by:** 01; y por `prompt-refiner-improvements` tickets 01-02 (D5: tocan los mismos call
sites de `usePromptRefiner` en ambas superficies)

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)
