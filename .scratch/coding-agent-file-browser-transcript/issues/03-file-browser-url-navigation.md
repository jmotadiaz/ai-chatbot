# 03: URL como única fuente de verdad del File Browser y retirada de `FileBrowserProvider`

**What to build:** eliminar el store duplicado de navegación del File Browser y `DeepLinkSync` para que la URL (`/files?scope=...&dir=...&file=...`) sea la única fuente de verdad con navegación nativa Atrás/Adelante (D1), migrar todos los consumidores a `PendingCommentsProvider` y `CodingAgentSessionIdsProvider` (D2, D4), y borrar `file-browser-provider.tsx`.

- [ ] Helpers puros de ubicación y enlaces en `lib/features/code/file-browser/file-links.ts`
      (o `file-browser-location.ts` reexportado):
      - `FileBrowserLocation { scope: FileBrowserScope; dir: string; file: string | null }`.
      - `parseFileBrowserLocation(searchParams)`: valida `scope` (`"uncommitted"` por defecto o
        `"tree"`), `file` y `dir` con `isSafeRelativePath` (rechazando `..`, absolutas, `\` y `\0`).
        Regla canónica: en `scope=uncommitted`, `dir` se ignora; en `scope=tree`, si hay `file`,
        `effectiveDir = dirname(file)` y el builder canónico omite `dir`; si no hay `file`,
        `effectiveDir = location.dir ?? ""`.
      - `fileBrowserLocationHref(project, sessionId, location)`, `dirViewHref`, `fileViewHref`,
        `diffViewHref` y `breadcrumbsForLocation(project, sessionId, location)`.
- [ ] Refactorizar la ruta `/files` y sus vistas para derivar de `useSearchParams()`:
      - `app/(chat)/agent/code/[project]/[sessionId]/files/page.tsx`: validar `searchParams` con
        `parseFileBrowserLocation` para el primer render SSR (manteniendo `capabilitiesProfile`).
      - `FileBrowserPage`: montar `CodingAgentSessionIdsProvider` y `PendingCommentsProvider`
        (eliminar `FileBrowserProvider` y `DeepLinkSync`). Verificar que `useSearchParams()`
        funciona limpio con `pnpm build:verify`.
      - `FileBrowserView`: leer ubicación con `useSearchParams()` + `parseFileBrowserLocation`
        (canonicalizar parámetros inválidos con `router.replace` si aplica); consumir
        `countByFile` de `usePendingComments()` en vez de recalcularlo en render.
      - `FileListItem`, `Breadcrumbs` y `ScopeTabs`: usar `<Link href={...}>` (o `router.push` en
        controles no-enlace como el botón atrás de `CodeViewFrame`). Mantener `<button disabled>`
        no navegable para estados deshabilitados (`!isGitRepo` en `ScopeTabs`, borrados sin diff en
        `FileListItem`).
      - `FileCodeView`, `DiffCodeView` y `CodeViewFrame`: recibir `project`/`sessionId`/`scope` por
        props o `useCodingAgentSessionIds()` y leer/mutar comentarios con `usePendingComments()`.
- [ ] Migrar el resto de consumidores y borrar `FileBrowserProvider`:
      - `AgentCodeChatLayout`: sustituir `FileBrowserProvider` por `CodingAgentSessionIdsProvider`
        + `PendingCommentsProvider`.
      - `SubagentSessionView`: sustituir `FileBrowserProvider` únicamente por
        `CodingAgentSessionIdsProvider` (`sessionId = subSessionId`), sin `PendingCommentsProvider`.
      - `AgentCodeChat` y `CommentableAgentResponse` (transitoriamente hasta ticket 04): usar
        `usePendingComments()`.
      - `ToolCallDetail` (`SubagentToolLink`) y `TurnFilesChanged`: usar `useCodingAgentSessionIds()`.
      - `CodingAgentMarkdownAnchor`: usar `useCodingAgentSessionIds()` y convertir los `Note Link`
        en `<Link href={url}>` puro, eliminando el `onClick` con `preventDefault()` + `applyLocation`.
      - Borrar `components/code/file-browser/file-browser-provider.tsx` y cualquier referencia a
        `FileBrowserProvider`, `createFileBrowserStore`, `useFileBrowser`, `useFileBrowserIds`,
        `applyLocation` y `DeepLinkSync`.
- [ ] Tests:
      - Actualizar `file-links.test.ts` y `file-browser-deep-link.test.ts` (round-trip canónico,
        omisión de `dir` con `file`, ignorado en `uncommitted`, rechazo de traversal, breadcrumbs).
      - Actualizar `subagent-session-view.test.tsx` (sin `FileBrowserProvider` ni
        `PendingCommentsProvider`, `SubagentToolLink` / `TurnFilesChanged` / `file:` apuntando a
        `subSessionId`).
      - Migrar las suites `agent-code-chat-*` y tests de componentes que hoy mockean o envuelven en
        `FileBrowserProvider` a `PendingCommentsProvider` + `CodingAgentSessionIdsProvider` reales
        (limpiando `localStorage` en `beforeEach`, ADR 0013).
      - Verificar `pnpm verify:fast` y `pnpm build:verify` en verde.

**Blocked by:** 02

**Status:** ready-for-agent
