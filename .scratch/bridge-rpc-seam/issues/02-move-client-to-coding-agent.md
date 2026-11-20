# 02: El cliente oficial del RPC pasa a coding-agent (`coding-agent/client`)

**What to build:** `WorkerClient` (con `WorkerRpcError` y `workerErrorDetails`) se muda de
`packages/chatbot/lib/features/code/worker-client.ts` al paquete proveedor
(`packages/coding-agent/src/client/`, exportado como `coding-agent/client`). El paquete dueño del
servidor pasa a ser dueño de las dos mitades del wire. **Movimiento mecánico: sin cambios de
comportamiento.**

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Mover `WorkerClient`, `WorkerRpcError` y `workerErrorDetails` a coding-agent. El
  constructor pierde la lectura de `config.codingAgentWorkerUrl()` (fachada del chatbot) y
  recibe `baseUrl` por inyección explícita; los puntos de composición del chatbot (routes BFF)
  pasan `new WorkerClient(config.codingAgentWorkerUrl())`. El cliente queda sin dependencias del
  consumidor.
- [ ] Los imports locales del cliente se deduplican con los del propio paquete: `PendingQueues`
  (hoy de `chatbot/lib/features/code/types`, duplicado del worker) pasa a importarse de la
  definición del worker; `ThinkingLevel` (hoy de `foundation-model/config`) se evalúa contra la
  de `runtime/gateway-catalog` — si difieren, mantener tipo local estructural y anotarlo para el
  ticket 04.
- [ ] `summarizeWorkerRpcParams` se muda con el cliente (por ahora como copia local; el ticket 05
  la deriva de la tabla declarativa).
- [ ] Actualizar todos los consumers del chatbot (routes BFF de `app/(chat)/api/agent/code/…` y
  tests que referencian el módulo) al nuevo import. Los `vi.mock` de los tests solo cambian de
  ruta; su eliminación es el ticket 06.
- [ ] Logger: el scope "bridge" se conserva o renombra a uno neutral (decisión menor del
  implementador, documentada en el PR).
- [ ] `pnpm verify:fast` en verde y `pnpm build:verify` en verde (cambio de exports de paquete).

## Comments

### Justificación conversada con el operador

Con un único consumidor en el mismo monorepo, co-localizar cliente y servidor gana a la convención
"el consumidor escribe su propio cliente": un PR cubre el contrato completo, el conformance
testing pasa a ser test interno del paquete (ticket 06, sin dependencia invertida), y la
duplicación de tipos muere por construcción. Precedente en el repo: el Model Gateway posee su
toolkit JS que los consumidores usan como dependencia de test.
