# 04: Bootstrap tri-estado y una sola ruta de capacidades

**What to build:** el cliente vuelve a pedir un dato cuando el servidor no pudo resolverlo, pero
hoy no puede distinguir eso de "la respuesta está vacía" más que en `thinking`. Además las cuatro
rutas GET de metadatos son cuatro peticiones que pueden inicializar la sesión en paralelo.

- [x] `CodingAgentBootstrap.modelId` pasa a `{ modelId: string | null } | null`, igual que
      `thinking`; `skills` y `prompts` siguen con `null` = no resuelto.
- [x] `GET /api/agent/code/sessions/[sessionId]/capabilities` devuelve el perfil del bootstrap
      (sin el snapshot) usando las mismas funciones que el render del servidor.
- [x] Un hook `useCodingAgentSessionCapabilities` reemplaza a los cuatro hooks de metadatos y
      vuelve a pedir solo lo que llegó sin resolver, en una sola petición.
- [x] Se borran las rutas GET `model`, `thinking-level`, `skills` y `prompts`, y sus hooks.
- [x] `MarkdownToSessionModal` recibe skills y prompts del chat en vez de volver a pedirlos.
- [x] Tests: semilla completa no dispara petición; semilla nula dispara una; worker caído en el
      render se recupera en el cliente; dos consumidores del mismo dato hacen una petición.

Fuera de la ruta de reenganche: este ticket solo afecta a modelo, nivel de razonamiento, skills
y prompts. `/connect`, `/snapshot`, `use-coding-agent.ts` y `ConnectableHttpAgent` no se tocan.

Decisión D3 cerrada (2026-11-20): se conserva una ruta de recuperación.

**Blocked by:** 03

**Status:** cerrado — implementado, verificado (verify:full) y mergeado en main
