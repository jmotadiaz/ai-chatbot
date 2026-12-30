# 05: Reubicación en archivos, panel flotante en File Browser, `DiffCodeView` y barra `"Open chat"`

**What to build:** implementar la función pura de reubicación de anclas en archivos, hidratar los hilos en el SSR del File Browser, mostrar hilos abiertos en un panel flotante (panel inferior en móvil), listar `"Outdated"`, resueltos y `"Outside diff"` encima del archivo (incluida carga de archivo completo en `DiffCodeView`), y añadir la barra inferior de pendientes con `"Open chat"` (spec D6, D7, D8).

- [ ] **Reubicación pura (`lib/features/code/comment-threads/relocate-anchor.ts`):**
      - Función pura `relocateCommentAnchor(anchor, fullFileContent: string | null)`:
        - Normaliza `\r\n` → `\n`.
        - Paso 1: coincidencia exacta en `[startLine..endLine]` → `{ status: "anchored", startLine, endLine }`.
        - Paso 2: coincidencia exacta de líneas completas más cercana a `startLine`, con guarda para líneas triviales (1 línea de `<= 3` caracteres tras `trim()`, p. ej. `}`, `{`, `);`, línea vacía → `"outdated"` en lugar de reubicar a otra función).
        - Paso 3: si falla el paso 2 y no es trivial, coincidencia exacta línea a línea tras `trim()` (tolerante a cambios de indentación), eligiendo la más cercana a `startLine`.
        - Si no hay coincidencia o `fullFileContent === null` → `{ status: "outdated" }`.
- [ ] **SSR de `/files` y estado local de hilos (`files/page.tsx`, `FileBrowserPage`, `FileBrowserView`):**
      - En `app/(chat)/agent/code/[project]/[sessionId]/files/page.tsx`, cargar `commentThreads` desde el Bridge (si el Worker no responde, degradar limpiamente a `[]` sin fallar la página).
      - Pasar `initialCommentThreads` al cliente y mantener estado local reactivo para `Resolve` / `Reopen`:
        - Invocar `POST /api/agent/code/sessions/[sessionId]/comment-threads/[threadId]/resolve`.
        - Ante `409 Conflict` (Turn en marcha, ya que `/files` no tiene SSE), mostrar aviso visible sin mutar el estado local.
        - Ante `200`, actualizar el estado local de `/files` y garantizar que al volver al chat se sincronice el snapshot actualizado (sin quedar en caché de ruta desfasada).
      - En listas de archivos (`Uncommitted` y `All files`), mostrar contador = hilos abiertos del archivo + comentarios pendientes nuevos (`!threadId`).
- [ ] **Panel flotante, cabecera de archivo y `DiffCodeView` (`CodeViewFrame`, `DiffCodeView`, `FileCodeView`):**
      - En `DiffCodeView`, cuando el archivo tiene hilos, cargar también el archivo completo (`fetchFile(project, path)`) para reubicar contra el archivo completo (no solo para `.md`). Si está borrado, binario o `tooLarge`, listar sus hilos abiertos como `"Outdated"` en la cabecera.
      - Si un hilo reubicado en `DiffCodeView` queda fuera de los hunks visibles (o cruza parcialmente el borde de un hunk), listarlo en la cabecera encima del diff con su número de línea actual (`Outside diff · L<n>`) y enlace directo a la vista de archivo completo, sin marcarlo `"Outdated"`.
      - Cabecera plegable sobre el archivo (`FileThreadsArchive`) para hilos `"Outdated"`, resueltos y `"Outside diff"`, con `Resolve` / `Reopen` y `"Reply…"`.
      - En las líneas con hilo abierto (vista código, diff y Markdown preview), marcar la línea y abrir un **panel flotante** anclado a la línea (`role="dialog"`, panel inferior en móvil `<= 820px`) para que el código no salte.
      - Regla de unicidad: pulsar cualquier línea cubierta por un hilo abierto abre ese hilo para replicar; nunca crear un segundo hilo abierto sobre un rango solapado.
      - El panel flotante y el compositor solo ofrecen `"Add to message"` / `"Update"` y `"Cancel"` (sin `"Send now"`). Accesibilidad completa: `Enter`/`Espacio` abre, `Cmd/Ctrl+Enter` añade a pendientes, `Escape` cierra y devuelve foco al ancla.
      - **Barra inferior de archivos:** visible solo si hay pendientes (nuevos o réplicas), mostrando el contador y **`"Open chat"`** (sin `"Send all"` ni progreso del agente).
- [ ] **Tests:**
      - `relocate-anchor.test.ts`: tabla completa (posición igual, desplazado exacto, múltiple coincidencia más cercana, línea trivial `}` → `"outdated"`, cambio de indentación, `\r\n` vs `\n`, archivo `null`/borrado).
      - Tests de componentes (`code-view-frame`, `diff-code-view`, `file-browser-view`, `comment-composer`): panel flotante + panel inferior móvil, `Outside diff` + `Outdated` + resueltos en cabecera, `409` al resolver durante Turn, contador de hilos + pendientes nuevos, barra con `"Open chat"`, navegación por teclado.
      - Verificar `pnpm verify:fast`.

**Blocked by:** 02, 03

**Status:** ready-for-agent
