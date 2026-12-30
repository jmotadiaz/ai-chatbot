# 06: Hilos desplegables en línea sobre `Response Comments` y navegación desde tarjetas

**What to build:** extender `AgentResponse` y `CommentableMarkdown` para mostrar los Comment Threads anclados a bloques de respuestas del agente, desplegables en línea al pulsar la marca del bloque, y conectar la navegación `"Show in response"` desde las tarjetas del chat (spec D8).

- [ ] **`AgentResponse` y `CommentableMarkdown`:**
      - Recibir los hilos abiertos anclados a `messageId` (junto a `responseComments` pendientes) manteniendo `CommentableMarkdown` memo-safe vía contexto React (ADR 0021).
      - Mantener marcada la línea/bloque mientras exista un hilo abierto en ese ancla (respetando la unicidad de 1 hilo abierto por línea/rango).
      - Al pulsar la marca (o `Enter`/doble clic sobre el bloque), desplegar el hilo **en línea** bajo ese bloque con:
        - Historial completo del hilo (Markdown y bloques de código), estado (`Replying…`, `No reply`, `Resolved`),
        - Controles `"Resolve"` / `"Reopen"` (desactivados mientras `isRunning`),
        - Caja `"Reply…"` con `"Add to message"` y `Cmd/Ctrl+Enter` (sin `"Send now"`).
      - Al resolver el hilo desde el despliegue en línea, contraerlo y retirar la marca del bloque (si había más de un hilo o se reabre desde la tarjeta, reflejarlo coherentemente).
- [ ] **Navegación desde tarjetas (`"Show in response"`):**
      - Al pulsar `"Show in response"` en una tarjeta de `kind: "response"` en `AgentConversation`, desplegar el hilo en línea sobre el bloque correspondiente de la respuesta de origen, hacer scroll hasta él y resaltarlo brevemente.
- [ ] **Invariante de Subagents:**
      - Verificar que `SubagentSessionView` (`enableResponseComments: false`, modo `readonly`) sigue sin renderizar marcas, compositores ni hilos en línea.
- [ ] **Tests de componentes:**
      - Tests en `agent-response`, `commentable-markdown` y `agent-conversation`: marca persistente con hilo abierto, despliegue y repliegue en línea, réplica añadida a `PendingCommentsStore` con `threadId`, `Resolve`/`Reopen` desactivados durante Turn, salto `"Show in response"`, y ausencia total en `SubagentSessionView`.
      - Verificar `pnpm verify:fast`.

**Blocked by:** 04

**Status:** resolved

## Comments

- **2026-12-30 — Corrección de diseño del operador:** la apertura de un hilo desde la marca de un bloque de respuesta del agente (y `"Show in response"` desde una tarjeta) pasa de despliegue en línea a **panel flotante** (reutilizando `CommentThreadPanel`, `role="dialog"`, panel inferior en móvil `<= 820px`, `Escape` devuelve foco al ancla), igual que en el File Browser. Las **tarjetas bajo el mensaje de usuario** se mantienen **en línea** en el flujo del chat. `spec.md` (US 21 y D8) actualizada en consecuencia.
