# 04: Migración del seam de tests del cliente y limpieza del shim del translator

**What to build:** las suites de componentes del chat dejan de mockear el hook entero y prueban
en los seams reales (store con MSW en rutas BFF; composer con props), y desaparece el re-export
huérfano del translator.

- [x] Las 8 suites `agent-code-chat-*` (salvo `agent-code-chat-layout-guard`, que prueba el
      layout) y `message-edit-chat.test.tsx` renderizan `AgentCodeChat` contra el store real con
      MSW en `/api/agent/code/**` (patrón de `use-coding-agent.lifecycle.test.tsx`) o, donde el
      comportamiento sea puramente de props, contra el composer del ticket 02. Se retiran los
      `vi.mock` del hook, del refiner y de `AgentConversation` que queden obsoletos.
- [x] `use-coding-agent.optimistic-reconciliation.test.tsx`: verificar que solo queden los mocks
      que exige `<AgentConversation>` (`next/navigation`, `app/providers`, `app/actions/theme`;
      el de `getSubagentSessionAction` ya se habrá retirado en el ticket 03). El binding
      optimista queda cubierto además en node por los tests unitarios del store del ticket 01.
- [x] Se borra `packages/chatbot/lib/features/code/pi-to-agui-translator.ts` junto con
      `packages/chatbot/tests/unit/agent-code/pi-to-agui-translator.test.ts` (su único propósito
      era verificar la identidad del re-export).
- [x] `pnpm verify:fast` verde y `pnpm verify:full` antes del merge si algún cambio toca el
      camino de reenganche.

**Blocked by:** 01, 02, 03

**Status:** cerrado — implementado y mergeado en `main` (2026-12-28)
