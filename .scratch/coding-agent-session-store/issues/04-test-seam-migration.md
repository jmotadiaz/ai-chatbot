# 04: Migración del seam de tests del cliente y limpieza del shim del translator

**What to build:** las suites de componentes del chat dejan de mockear el hook entero y prueban
en los seams reales (store con MSW en rutas BFF; composer con props), y desaparece el re-export
huérfano del translator.

- [ ] Las 8 suites `agent-code-chat-*` renderizan `AgentCodeChat` contra el store real con MSW
      en `/api/agent/code/**` (patrón de `use-coding-agent.lifecycle.test.tsx`) o, donde el
      comportamiento sea puramente de props, contra el composer del ticket 02. Se retiran los
      `vi.mock` del hook, del refiner y de `AgentConversation` que queden obsoletos.
- [ ] `use-coding-agent.optimistic-reconciliation.test.tsx`: retirar los mocks ajenos al seam
      (navigation/providers) que el store ya no necesite; el binding optimista queda cubierto
      además por los tests unitarios del store del ticket 01.
- [ ] Se borra `packages/chatbot/lib/features/code/pi-to-agui-translator.ts`; su test de
      conformidad importa `PiToAguiTranslator` desde `coding-agent/agui/pi-to-agui-translator`.
- [ ] `pnpm verify:fast` verde y `pnpm verify:full` antes del merge si algún cambio toca el
      camino de reenganche.

**Blocked by:** 01, 02, 03

**Status:** ready-for-agent
