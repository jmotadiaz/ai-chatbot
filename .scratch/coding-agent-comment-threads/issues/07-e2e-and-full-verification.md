# 07: Recorrido E2E de Comment Threads, documentación y verificación integral

**What to build:** cubrir el flujo completo de Comment Threads con Playwright en el Test Environment, actualizar la documentación viva del repositorio si procede y ejecutar `pnpm verify:full` en verde (spec Testing Decisions §5).

- [ ] **Escenario de Worker y prueba E2E Playwright (`packages/chatbot/tests/e2e/agent-code/comment-threads.spec.ts`):**
      - Configurar el escenario en el Worker scenario server (`:3017`) para un Turn con comentarios que emite `coding_agent_comment_threads_turn_started` y responde mediante `reply_to_comment`, más `setCommentThreadResolved`.
      - Recorrido completo en navegador real:
        1. Abrir un archivo en el File Browser (`/files`), comentar una línea con `"Add to message"`.
        2. Verificar que la barra inferior muestra el contador de pendientes y pulsar `"Open chat"`.
        3. Enviar desde el composer del chat (probando envío con comentarios), verificar `"Replying…"` y la aparición en directo de la respuesta en la tarjeta bajo el mensaje.
        4. Recargar la página (`page.reload()`) y comprobar que el hilo y su respuesta persisten desde `SessionSnapshot`.
        5. Pulsar `"Resolve"`, recargar para confirmar persistencia, y pulsar `"Reopen"` verificando que vuelve a estar abierto también al abrir el archivo en `/files`.
- [ ] **Documentación y guardarraíles:**
      - Actualizar `packages/coding-agent/AGENTS.md` (añadir la extensión in-process `comment-threads`, la nueva RPC `setCommentThreadResolved` y el evento `coding_agent_comment_threads_turn_started` en las tablas de archivos/extensiones).
      - Verificar que `packages/coding-agent/tests/unit/architecture/public-surface.test.ts` y `no-process-env-mutations.test.ts` pasan intactos.
- [ ] **Verificación completa:**
      - Ejecutar `pnpm verify:full` (lint, typecheck, unit suites, infra, `build:verify`, inspección de bundle y suite Playwright E2E completa).

**Blocked by:** 04, 05, 06

**Comments:** E2E scenario and Playwright journey implemented, documentation updated, and architecture guardrails verified. The full `pnpm verify:full` runs on the integrated branch (the orchestrator owns the serialized verification).

**Status:** resolved
