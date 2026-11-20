# 05: Tabla declarativa de métodos RPC en `http.ts`

**What to build:** la tabla de métodos RPC se declara una vez. Los tres switches de ~17 casos de
`handleRpc` (dispatch, `summarizeRpcParams`, `summarizeRpcResult`) se sustituyen por una tabla
declarativa `RPC_METHODS` donde cada método define sus cuatro caras: validación de params,
handler, summarizer de params y summarizer de result. El dispatch, el logging y el mapeo de
errores quedan como bucles genéricos. Sin cambio de comportamiento observable.

**Blocked by:** 04 (la tabla consume los códigos tipados y el mapping código→status).

**Status:** ready-for-agent

- [ ] `RPC_METHODS: Record<RpcMethod, RpcMethodSpec>` con
  `RpcMethodSpec = { validate(params): TypedError | null; handle(params): Promise<result | ReadableStream>; summarizeParams(params): unknown; summarizeResult(result): unknown }`.
  Los 17 handlers existentes se convierten en entradas literales, uno por método.
- [ ] `handleRpc` queda reducido a: parse → lookup en tabla → validate (error tipado →
  jsonResponse con el status del ticket 04) → handle → stream o jsonResponse, con el logging
  (`rpc.request` con `summarizeParams`, `rpc.response` con `summarizeResult`) como código
  genérico.
- [ ] El default de método desconocido (`-32601`) y los parse errors (`-32700`) siguen fuera de
  la tabla, como hoy.
- [ ] `summarizeWorkerRpcParams` del cliente (mudado en el ticket 02) deja de ser una copia: al
  convivir en el mismo paquete, importa los summarizers de params directamente de la tabla (o
  vía `protocol`). La cuarta copia de la tabla muere; solo queda la decisión menor de si el
  summarizer de params se exporta desde `protocol` o desde el módulo de la tabla — la toma el
  implementador y la documenta en el PR.
- [ ] Sin cambios de wire: los mismos responses byte-a-byte para los mismos inputs (los tests de
  `tests/unit/rpc/` deben pasar sin ediciones de expectativas, salvo las que el ticket 04 ya
  cambió).
- [ ] `pnpm --filter coding-agent test:unit tests/unit/rpc/` y `pnpm verify:fast` en verde.
