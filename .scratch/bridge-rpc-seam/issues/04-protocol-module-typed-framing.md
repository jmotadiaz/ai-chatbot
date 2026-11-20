# 04: Módulo `protocol` compartido, errores pre-stream tipados y status HTTP reales

**What to build:** los errores pre-stream del worker (`sendPrompt`, `connectToSession`) se
responden como JSON-RPC error con **status HTTP real** (409/404/400) antes de construir el
stream, usando códigos tipados definidos en un módulo `protocol` compartido por el cliente y el
servidor (ambos ya en coding-agent). El catch 409 de `connect/route.ts` vuelve a ser alcanzable
(ADR 0007) y `queue.ts` mapea por código en vez de por regex (fin del defecto 4).

Este ticket cambia deliberadamente el contrato actual "RPC stays 200, error sale por el body"
(comentario en `createEventStream`, `turn-runner.ts:210-213`). **El ADR que registra el cambio
requiere sign-off del operador antes del merge.**

**Blocked by:** 01.

**Status:** ready-for-agent

- [ ] Nuevo módulo exportado `coding-agent/protocol`: wire del RPC (`RpcRequest`,
  `RpcResponse`, `Cursor`, `PendingQueues`) y códigos de error tipados
  (`QUEUE_CONFLICT=409`, `SESSION_NOT_FOUND`, `CURSOR_EPOCH_MISMATCH`, `INVALID_PARAMS`,
  `INTERNAL`). El cliente (`coding-agent/client`) pasa a consumirlo — fin de las declaraciones
  duplicadas. El subpath entra en la superficie del ticket 08.
- [ ] `http.ts`: `jsonResponse` gana campo `status`; el catch terminal mapea el código del error
  a status (409 → 409, SESSION_NOT_FOUND → 404, INVALID_PARAMS → 400, resto → 500) en vez del
  200 fijo actual. El mapping código→status vive una sola vez (junto a la tabla del ticket 05).
- [ ] `turn-runner.ts`: `createEventStream` corre su `resolve()` ANTES de construir el
  `ReadableStream` (hoy corre dentro de `start()` y el throw se convierte en error de stream
  post-200). Los errores de setup se lanzan tipados (`CursorEpochMismatchError`,
  `SessionNotFoundError`) y suben al catch de `handleRpc` → status HTTP real. Actualizar el
  comentario "exactly as before the refactor": ya no es así, y es lo que registra el ADR.
- [ ] `handleRpc` `connectToSession`: el mismatch de epoch responde 409 tipado; la respuesta ya
  no depende de que el cliente lea el texto del error.
- [ ] `connect/route.ts:120-125`: sustituir `err.message.includes("Cursor epoch mismatch")` por
  la comprobación del código tipado/`WorkerRpcError.code === 409`.
- [ ] `queue.ts:68-86`: eliminar las tres regexes; mapear exclusivamente por `code` vía
  `workerErrorDetails`. El mensaje del worker sigue viajando verbatim en el body.
- [ ] Worker: `Session not found` deja de colapsar a `-32603`; se lanza tipado y mapea a 404.
- [ ] El mirror `packages/chatbot/lib/features/code/pending-queues.ts` pasa a reexportar/importar
  de `protocol` (mantener las funciones de conveniencia, eliminar las declaraciones duplicadas).
- [ ] Tests worker: extender `packages/coding-agent/tests/unit/rpc/http-transport-*.test.ts` con
  los nuevos framings (pre-stream 409/404/400, epoch mismatch como 409 pre-stream).
- [ ] ADR nuevo (inglés, `docs/adr/`): contrato del seam Bridge↔Worker — (a) ownership: servidor
  + cliente oficial viven en coding-agent; explicitar que extiende el precedente de toolkit
  oficial de ADR 0013 un paso más allá (cliente de producción, no solo tools de test) y por
  qué es legítimo aquí: la dependencia `chatbot → coding-agent` ya existe en el workspace, a
  diferencia del Gateway que ADR 0010 mantiene desacoplado y cuyo toolkit quedó acotado a
  "no production client"; el seam quedó además explícitamente excluido de la migración de
  ADR 0013; (b) framing de errores pre-stream con status HTTP tipados y qué se preserva del
  framing en el cuerpo del stream; (c) propiedad de escenarios: los de conformance de protocolo
  son del proveedor (coding-agent), los journeys de consumidor son del chatbot (matiz respecto
  al "consumer-owned" de ADR 0013). Referenciar ADR 0007 y ADR 0015 como reparación de sus
  garantías.
- [ ] `pnpm verify:fast` en verde; despliegue coordinado worker+chatbot (mismo `pnpm preview`,
  ventana de ~1-2 min aprobada por el operador).

## Comments

### 2026-11-20 — aprobación del operador: dirección del contrato

El operador aprobó el cambio de contrato de framing: errores pre-stream validados antes de
construir el stream y respondidos con status HTTP tipados (409/404/400), rompiendo
deliberadamente el "RPC stays 200, error sale por el body" actual. El ADR se redacta con esta
dirección ya aprobada; la revisión pre-merge queda limitada a la fidelidad del texto (la
aprobación original pedía revisar el ADR como gate de done — se mantiene, pero ya no es una
decisión de dirección sino de redacción). El despliegue sigue requiriendo la ventana de ~1-2
min aprobada por el operador según las guardrails de producción.
