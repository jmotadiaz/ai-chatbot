# 02: Composer compartido entre el chat y el modal Markdown-to-Session

**What to build:** un único módulo `CodingAgentComposer` (shell controlado) que usan
`AgentCodeChat` y `MarkdownToSessionModal`, eliminando el cableado duplicado de chips de Skill,
modal de Prompty, Prompt Refiner y controles de envío.

- [ ] El composer recibe el borrador controlado (texto, adjuntos y skills seleccionadas con sus
      setters) y posee el shell: `Textarea` con `SkillChip` líderes, `SkillsControl` (+
      `PromptFormModal` interno), controles Undo/Refine del Prompt Refiner vía props, botón de
      envío con estado de bloqueo/carga y slot para la acción secundaria (queue follow-up).
- [ ] `leadingControls` (slot opcional) aloja lo solo del chat: ReasoningControl y
      AttachmentsControl. Sin adjuntos en el padre, el composer no pinta control de adjuntos.
- [ ] `AgentCodeChat` conserva fuera del composer: lógica de submit (`buildUserContent`,
      serialización de Response Comments, guarda mid-turn), parked draft y banner del Message
      Edit, chip de Pending Message y sus acciones. Su comportamiento visible no cambia.
- [ ] `MarkdownToSessionModal` adopta el shell sin adjuntos/reasoning/cola y deja de repedir
      `/models` si el dato puede salir de las capabilities sembradas (o lo mantiene tras el
      composer si el picker lo exige; registrar la elección en el PR).
- [ ] Tests: las suites `agent-code-chat-*` y `markdown-to-session-modal` pasan; una suite del
      composer con props cubre chips, refiner deshabilitado, submit bloqueado y modal de Prompty
      sin montar el chat entero.

Fuera de alcance: `FileBrowserProvider` y los Response Comments (candidato 2); el composer solo
sigue recibiendo `pendingComments` como hasta hoy vía el padre.

**Blocked by:** 01; y por `prompt-refiner-improvements` tickets 01-02 (D5: tocan los mismos call
sites de `usePromptRefiner` en ambas superficies)

**Status:** ready-for-agent
