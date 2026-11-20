# 06: Contract testing — conformance interno en coding-agent + MSW en los unit tests del chatbot

**What to build:** el seam queda probado de punta a punta. (a) Una **suite de conformance interna
de coding-agent**: el `startHttpTransport` real en un puerto efímero contra el `WorkerClient`
real (ambos ya viven en el paquete, ticket 02), con escenarios compartidos; cualquier cambio de
framing rompe la propia suite del paquete aunque los tipos compilen. (b) Los unit tests de los
routes BFF del chatbot dejan de mockear la clase y pasan a interceptar el HTTP con MSW
(ADR 0013: sustituir en el seam HTTP, nunca en el código del consumidor).

**Blocked by:** 02, 04.

**Status:** ready-for-agent

- [ ] Toolkit de escenarios del worker (patrón del Model Gateway, `packages/model-gateway/js/`):
  escenarios declarados contra `coding-agent/protocol` ("happy run con tools", "conflicto de cola
  → 409", "epoch mismatch", "session not found", "error pre-stream de message edit"). Sin
  transporte: solo datos y render a respuestas. El toolkit vive con el proveedor (coding-agent)
  y el chatbot lo consume como dependencia de test — propiedad registrada en el ADR del
  ticket 04.
- [ ] **Suite de conformance en `packages/coding-agent/tests/`**: para cada escenario, levantar
  `startHttpTransport` en puerto efímero, apuntar el `WorkerClient` real y afirmar los tipos
  runtime (status, `id`, códigos, forma del stream). Ejercicio HTTP completo (incluye el framing
  de `writeFetchResponseToNode`), no llamadas directas a `handleRpc`. Este test es el que habría
  cazado los defectos 1-3 (el de los IDs invertidos es type-safe; los tipos solos no bastan).
- [ ] **Adaptador MSW** que renderiza los mismos escenarios como handlers
  `http.post(<worker>/rpc)` — único archivo que conoce MSW, mismo recorte que
  `model-gateway/js/src/msw.ts` (soporte de streams con pacing incluido).
- [ ] Migrar los tests de `packages/chatbot/tests/unit/agent-code/` que hoy hacen
  `vi.mock("…/worker-client")` a MSW: el route, el `WorkerClient` y el relay corren reales; el
  doble responde desde fuera del paquete. Al terminar, **cero `vi.mock` del seam** en la suite
  unit del chatbot.
- [ ] Los escenarios de error (409 pre-stream, epoch mismatch) tienen su unit test de route en
  el chatbot: esto es lo que hace reproducibles los defectos 1-2 para siempre.
- [ ] Los demás `vi.mock` de esos archivos (`withAuth`, `session-store`, `tracing`) NO se tocan
  (non-goal del spec).
- [ ] `pnpm verify:fast` en verde.

## Comments

### Decisión conversada con el operador

Los tipos compartidos evitan el drift estructural (compilación); la suite de conformance evita el
drift de comportamiento (runtime). Contract testing = ambos; ninguno sustituye al otro. La
mudanza del cliente (ticket 02) es lo que permite que el conformance sea un test interno del
paquete, sin que coding-agent importe código del chatbot en ningún momento.
