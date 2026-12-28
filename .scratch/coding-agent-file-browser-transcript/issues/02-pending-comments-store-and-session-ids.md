# 02: `PendingCommentsStore` con alcance de sesión y `CodingAgentSessionIdsProvider`

**What to build:** extraer el dominio de comentarios y su store persistido en `localStorage` fuera de `components/code/file-browser/` (D2), eliminando la dependencia invertida `lib/ → components/`, y crear el contexto estático `CodingAgentSessionIdsProvider` para los enlaces que necesitan `{ project, sessionId }` (D4).

- [ ] Dominio puro de comentarios en `lib/features/code/pending-comments/`:
      - `types.ts`: mover `LineRange`, `FilePendingComment`, `ResponsePendingComment`,
        `PendingComment`, `isResponseComment` y `sameAnchor` desde
        `components/code/file-browser/types.ts` (manteniendo compatibilidad temporal vía re-export
        en `file-browser/types.ts` hasta el ticket 03/04 si hace falta).
      - `serialize-comments.ts`: mover desde `components/code/file-browser/serialize-comments.ts`
        manteniendo salida byte-idéntica.
      - `response-comments.ts` (en `lib/features/code/`): dejar de importar desde `components/`.
- [ ] Store framework-free en `lib/features/code/pending-comments-store/`:
      - `createPendingCommentsStore(sessionId, deps?)` con interfaz estrecha:
        `subscribe`, `getSnapshot`, `getServerSnapshot`, `upsert`, `remove`, `clear`.
      - Clave `coding-agent:comments:<sessionId>`, lectura síncrona de `storage` en el constructor
        del cliente, `getServerSnapshot()` devolviendo un snapshot vacío constante y compartido
        (sin `useEffect` de hidratación; ningún consumidor lee `store.getSnapshot()` fuera de
        `useSyncExternalStore`).
      - `PendingCommentsSnapshot` inmutable con lista `comments` e índices precalculados
        (`byMessageId`, `byFile`, `byFileAndStartLine`, `countByFile`) recalculados solo en
        mutación.
      - `upsert` reemplaza por `id` o por `sameAnchor` (permitiendo editar un comentario heredado
        `start=end` como rango `start..end` preservando `existing.id` sin duplicarlo, D6);
        parseo defensivo de JSON corrupto y escritura tolerante a errores de cuota; `storage`
        inyectable en `deps`.
- [ ] Adaptador React y componentes de comentarios en `components/code/comments/`:
      - `pending-comments-provider.tsx`: `PendingCommentsProvider` (patrón `storeRef` con `key` por
        `sessionId`) y `usePendingComments()` sobre `useSyncExternalStore`.
      - Mover `PendingCommentsBar` a `components/code/comments/pending-comments-bar.tsx`
        consumiendo `usePendingComments()`.
- [ ] Contexto estático `CodingAgentSessionIdsProvider` (`{ project, sessionId }`, valor memoizado,
      sin store) + `useCodingAgentSessionIds()` (devuelve `null` si falta provider para degradación
      segura en tests aislados).
- [ ] Tests:
      - Nuevo `pending-comments-store.test.ts` (node con `storage` en memoria): carga inicial
        síncrona con borradores preexistentes, `getServerSnapshot()` vacío estable, `upsert` por
        `id` y por `sameAnchor`, edición de comentario heredado `start=end` como rango `start..end`
        preservando `id` sin duplicado, `remove`, `clear`, índices precalculados con referencias
        estables y tolerancia a JSON corrupto / errores de escritura.
      - `serialize-comments.test.ts` apuntando a `lib/features/code/pending-comments/serialize-comments`.
      - Verificar `pnpm verify:fast` en verde.

**Blocked by:** ninguno

**Status:** ready-for-agent
