# 04: Módulo unificado `CommentableMarkdown` sin `MutationObserver` ni `marked.lexer`

**What to build:** sustituir las dos implementaciones divergentes de Markdown comentable (`MarkdownPreview` con `marked.lexer` + N `<Response>`, y `CommentableAgentResponse` con `MutationObserver` sobre DOM de Streamdown) por un único módulo presentacional estrictamente controlado `CommentableMarkdown` (D5, D6).

- [ ] Helpers puros de segmentación en `lib/features/code/markdown-comment-blocks.ts`:
      - Segmentación 1:1 con `parseMarkdownIntoBlocks` de Streamdown calculando offsets de línea en
        una sola pasada O(n) sobre `content`.
      - `codeRange`, `classifyBlock`, `isHeadingSource` (unificando las copias actuales de
        `markdown-preview.tsx` y `commentable-agent-response.tsx`), respetando fences `mermaid`,
        fences cerrados/sin cerrar y headings ATX/Setext.
- [ ] Componente presentacional controlado `components/code/commentable-markdown.tsx`:
      - Interfaz estrecha y agnóstica del dominio de comentarios (sin `PendingCommentsStore`, sin
        `CommentComposer`, sin portales): `content`, `commentedStartLines: ReadonlySet<number>`,
        `selectedLine: number | null`, `onSelectRange(range, anchorEl, align?)`,
        `showCodeLineNumbers?: boolean`, `noteLinkBasePath?: string`, `tokensByLine?`, `className?`.
      - Renderiza una única instancia de `<Response BlockComponent={CommentableBlock} parseIncompleteMarkdown={false}>`.
      - Todo estado dinámico que cambia con el mismo `content` (`commentedStartLines`,
        `selectedLine`, `onSelectRange`, `showCodeLineNumbers` y los tokens Shiki asíncronos de
        `useCodeBlockTokens`) viaja por **React Context memoizado** para atravesar el `memo`
        estricto de `components/chat/response.tsx:47` (`prev.children === next.children`).
      - Anclas unificadas (D6): líneas de código → `{ start: L, end: L }`; ítems de lista / filas
        de tabla vía posición mdast → línea exacta `L`; bloques no-código → rango completo
        `{ start: block.start, end: block.end }`. Preservar guarda `INTERACTIVE` en `onDoubleClick`
        y `onKeyDown`, y dejar pasar fences `mermaid` a Pele sin anclaje por línea de código.
      - Bloques de código no-Mermaid de nivel superior renderizados en JSX declarativo con:
        - cabecera ligera con lenguaje + botón de **Copiar** (en ambas superficies),
        - cada línea como elemento React con `data-line-number={sourceLine}` y handlers
          declarativos, mostrando u ocultando el gutter numérico según `showCodeLineNumbers`.
        - Cero `MutationObserver` y cero `querySelectorAll` sobre `pre[data-streamdown=...]`.
- [ ] Integración en las dos superficies y limpieza:
      - `CodeViewFrame`: mantiene **un único** estado `selectedRange` (`LineRange`) y **un único**
        `<CommentComposer>` para Raw, Diff y Preview; monta `CommentableMarkdown` con
        `showCodeLineNumbers={true}` y preserva `existing.id` al guardar (compatibilidad D6 con
        comentarios heredados `start=end`).
      - `AgentResponse`: cuando `messageId` y `turnNumber` están definidos, monta
        `CommentableMarkdown` con `showCodeLineNumbers={false}` y su `<CommentComposer>` conectado
        a `usePendingComments()` (preservando `existing.id`).
      - Eliminar `commentable-agent-response.tsx`, `line-comments.tsx` y `markdown-preview.tsx`
        (comprobando que `marked` ya no se usa para segmentar bloques comentables).
- [ ] Tests:
      - Nuevo `markdown-comment-blocks.test.ts` (node): bloques con líneas en blanco, headings
        ATX/Setext, listas, tablas, fences cerrados/sin cerrar y `mermaid`.
      - Tests de componente de `CommentableMarkdown` (fusionando `markdown-preview-comments.test.tsx`,
        `markdown-preview.test.tsx` y los casos comentables de `agent-response-comments.test.tsx`):
        marcadores accesibles, selección de línea/rango, cabecera + botón Copiar en bloques de
        código, `showCodeLineNumbers` (`true` vs `false`), actualización de tokens Shiki y marcas
        atravesando el `memo` de `<Response>`, y preservación de `mermaid` y `INTERACTIVE`.
      - Actualizar `code-view-frame.test.tsx` (toggle Raw/Preview y edición de comentario heredado
        `start=end` como rango).
      - Verificar `pnpm verify:fast` en verde.

**Blocked by:** 02, 03

**Status:** ready-for-agent
