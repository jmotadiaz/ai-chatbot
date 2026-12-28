# 07: ADR 0021 y actualización del glosario en `CONTEXT.md`

**What to build:** registrar la decisión arquitectónica final que cierra la cadena del architecture review (ADR 0016–0021) y afinar el glosario de dominio en `CONTEXT.md` (D7).

- [ ] Redactar `docs/adr/0021-coding-agent-transcript-projection-url-file-browser-and-commentable-markdown.md`
      en inglés (regla de `AGENTS.md`), documentando los tres módulos/seams:
      - `TranscriptProjector` como proyección pura de presentación en una pasada (`projection`
        reemplazando `items` en `useCodingAgent`, con `enableResponseComments: !isReadonly` y
        `selectAbandonedBranch` compartido).
      - URL como única fuente de verdad de la navegación del File Browser (`/files?scope&dir&file`)
        desacoplada de `PendingCommentsStore` (alcance de sesión en `localStorage` sin `useEffect`
        de hidratación) y del contexto estático `CodingAgentSessionIdsProvider`.
      - `CommentableMarkdown` como único módulo presentacional controlado sobre Streamdown con
        bloques de código JSX (cabecera + copiar, `showCodeLineNumbers`, cero `MutationObserver`)
        y anclas unificadas `startLine..endLine`.
      - Añadir nota breve de actualización en `docs/adr/0020-*.md` indicando que el adaptador
        `useCodingAgent` expone `projection` en lugar de `items`.
- [ ] Actualizar `CONTEXT.md` (en inglés, sin alias en español):
      - Afinar **File Browser** (su navegación vive en la URL; sin store de navegación).
      - Afinar **Coding Agent UI** (incluye `TranscriptProjector`, `PendingCommentsStore` y
        `CommentableMarkdown`).

**Blocked by:** 06

**Status:** ready-for-agent
