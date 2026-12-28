# Spec: Proyección de transcripción, File Browser con URL pura y Markdown comentable del Coding Agent

**Status:** ready-for-agent — spec revisada contra el código, decisiones D1–D7 acordadas con el operador y 7 tickets creados en `issues/` (2026-12-28)

**Origen:** candidato 2 (*"Vale la pena explorar" · en proceso · Coding Agent UI* — *«Desenredar el
estado de File Browser, la proyección de la transcripción y el Markdown comentable»*) del
architecture review `architecture-review-es`:

- ES: `packages/coding-agent/.pi-prod/artifacts/ai-chatbot/architecture-review-es/index.html` (publicado 2026-11-19)
- EN: `packages/coding-agent/.pi-prod/artifacts/ai-chatbot/architecture-review/index.html`

Los otros cinco candidatos del informe ya están implementados y mergeados en `main`:

- Candidato 3 (seam Bridge↔Worker): ADR 0016.
- Candidato 5 (Coding Agent Workspace y extensiones en proceso): ADR 0017.
- Candidato 4 (Coding Agent Bridge, propiedad de sesión y bootstrap): ADR 0018.
- Candidato 6 (proyección de rama en el Worker e identidad de mensajes): ADR 0019.
- Candidato 1 (store de sesión headless y composer compartido): ADR 0020 (mergeado 2026-12-28).
  Su spec dejó explícitamente este candidato fuera de alcance como *«un effort separado»*.

Este esfuerzo es el **último pendiente del informe** y cierra la cadena. No reabre ninguno de
los ADR anteriores. La parte de "proyección" que le queda por hacer es **exclusivamente la
proyección de presentación en el cliente** (`Message[]` AG-UI → bloques de conversación del
Coding Agent UI); la proyección de la rama de Pi en el Worker (`BranchTranscriptProjector`,
ADR 0019) ya existe y no se toca.

Términos de dominio en su forma canónica de `CONTEXT.md`: **Coding Agent Client**, **Coding
Agent UI**, **Coding Agent Session**, **Turn**, **Message**, **ReAct Cycle**, **Message Edit**,
**Abandoned Branch**, **Pending Message**, **Steering**, **File Browser**, **File Reference**,
**Note Link**, **Response Comment**. Se usa "Pending Comments" únicamente como nombre técnico
del store de borradores de comentarios aún no enviados (`PendingComment`), no como término del
glosario.

---

## Problem Statement

La superficie visual del Coding Agent UI que rodea a la conversación y al File Browser acumula
tres defectos estructurales que se refuerzan entre sí: estado de navegación duplicado y
acoplado a los borradores de comentarios, dos implementaciones distintas de Markdown comentable
con parsers de bloques diferentes, y una proyección de la transcripción en varias pasadas que
produce conteos divergentes en Message Edit y re-renders innecesarios al escribir en el composer.

Cada afirmación del reporte se verificó contra el código actual (tras el merge de ADR 0020):

| # | Afirmación del reporte | Verificación en el código actual |
|---|---|---|
| 1 | `FileBrowserProvider` agrupa parámetros de ruta, estado del árbol en `/files` y comentarios de sesión | **Confirmado.** `FileBrowserStore` (`components/code/file-browser/file-browser-provider.tsx:19-27`, 265 L en total) guarda `scope`, `pathStack`, `activeFile` junto a `pendingComments` y su persistencia en `localStorage` bajo `coding-agent:comments:<sessionId>`. |
| 2 | Montaje ficticio / forzado en vistas de chat y Subagent | **Confirmado.** Hay **tres** montajes de `FileBrowserProvider`: `agent-code-chat-layout.tsx:62` (chat), `file-browser-page.tsx:71` (ruta `/files`) y `subagent-session-view.tsx:39` (Subagent, que es de solo lectura y ni siquiera recibe `pendingComments` en `AgentConversation`, líneas 57-62, pero envuelve todo por si el contenido lo pide). |
| 3 | Imports invertidos hacia File Browser desde la conversación y desde `lib/` | **Confirmado.** `AgentCodeChat` (`agent-code-chat.tsx:228-230,316,323`) llama a `useFileBrowser()` para leer `pendingComments` y `clearComments()`; `CommentableAgentResponse` (`commentable-agent-response.tsx:29,274`) llama a `useFileBrowser().actions` para `upsertComment`/`removeComment`; `lib/features/code/response-comments.ts:6` importa tipos desde `@/components/code/file-browser/types`; `coding-agent-markdown-anchor.tsx:13,53` usa `useFileBrowser()` tanto para `{project, sessionId}` como para `actions`. |
| 4 | La URL no refleja la navegación interna del File Browser; necesita `DeepLinkSync` | **Confirmado y con parche adicional.** Las acciones `setScope`, `pushPath`, `truncatePath`, `openFile` y `closeFile` (`file-browser-provider.tsx:137-146`) **solo mutan memoria**, nunca la URL. El provider solo lee `initialLocation` al montar (con `eslint-disable` de `exhaustive-deps` en la línea 216), y `DeepLinkSync` (`file-browser-page.tsx:43-56`) reconcilia después vía `useEffect` → `actions.applyLocation`. Además, los `Note Link` (`coding-agent-markdown-anchor.tsx:82-95`) tienen un `onClick` con `event.preventDefault()` + `actions.applyLocation(...)` + `router.push(url)` cuyo propio comentario admite el parche: *"The provider ignores post-mount URL changes, so a same-route Link alone would leave the view untouched"*. |
| 5 | Rehidratación de comentarios con ventana vacía | **Confirmado.** `INITIAL_STATE` arranca con `pendingComments: []` y los comentarios reales se cargan en `useEffect` (`hydrateComments`, líneas 132-135 y 222-224). Reconstruir el store en cada cambio de URL los vaciaría temporalmente (parpadeo y riesgo para consumidores como la guarda de comentarios huérfanos de `AgentCodeChat`). Por eso el comentario del provider advierte que cambios de URL posteriores no deben reconstruir el store. |
| 6 | Comentado de Markdown implementado dos veces | **Confirmado con matiz sobre lo compartido.** Ambas superficies comparten `COMMENTABLE_BLOCK_COMPONENTS` y `LineCommentsContext` (`components/code/line-comments.tsx`, que ancla ítems de lista y filas de tabla mediante `node.position.start.line` del mdast) y el `<Response>` (Streamdown), pero **segmentan y posicionan los bloques con dos parsers distintos**: `MarkdownPreview` usa `marked.lexer` (`markdown-preview.tsx:11,75-112`, 352 L) y renderiza **un `<Response>` por bloque** (más `CodeViewLine` con tokens Shiki para código); `CommentableAgentResponse` usa `parseMarkdownIntoBlocks` de Streamdown (`commentable-agent-response.tsx:20,112-141`, 455 L) y `<Response BlockComponent={CommentableBlock}>`. Las reglas tampoco coinciden del todo: MarkdownPreview comenta `block.lineNumber` y usa `index > 0` para el margen; respuestas comenta el rango `block.start..block.end` en doble clic y calcula `isLeading` saltándose bloques `null` en blanco. |
| 7 | Portales DOM y post-procesado frágil en el comentado | **Confirmado.** `CommentComposer` se renderiza con `createPortal(content, document.body)` (`file-browser/comment-composer.tsx:10,348`). En las respuestas, las líneas de código no se emiten ancladas desde React: Streamdown pinta el fence y un **`MutationObserver`** (`commentable-agent-response.tsx:319-368`) hace `querySelectorAll` sobre `[data-streamdown="code-block"]` y `pre[data-streamdown="code-block-body"] > code > span` para añadir clases y `data-*` por posición de índice. |
| 8 | Proyección en dos etapas `AgentItem` → `ConversationBlock` con desfase en el conteo de Message Edit | **Confirmado y con causa exacta.** Tras ADR 0020, `useCodingAgent` (`lib/features/code/hooks/use-coding-agent.ts:141-150`, 174 L) calcula `items = groupItems(state.messages, state.toolErrors, state.toolTimings, { project })` en el adaptador React y lo expone. Encima, `AgentConversation` vuelve a proyectar `buildConversationBlocks(items)` (`agent-conversation.tsx:98`), calcula `filesBlockIds` con un recorrido inverso aparte (112-124) y `responseTargets` con `responseCommentTargets(items, isRunning)` (125-131, tercer recorrido). Mientras tanto, `AgentCodeChat` calcula `editedIndex` y `discardedCount` sobre **`items`** (`agent-code-chat.tsx:158-161`) y el banner muestra *"N later messages will be discarded on send"* (línea 488), pero `AgentConversation` atenúa sobre **`blocks`** (`agent-conversation.tsx:169`). `items` incluye además entradas `{ kind: "reasoning" }` y mensajes assistant sin texto que no producen bloque `response`, así que el número del banner y los bloques atenuados no coinciden. |
| 9 | Se pierde la memoización de `AgentMessage` al escribir | **Confirmado con causa exacta.** `AgentMessage` está envuelto en `memo` con comparador `areEqual` (`agent-message.tsx:34-69`) que compara `onEditUserMessage` por referencia. Pero `handleEditMessage` en `AgentCodeChat` es una función plana sin `useCallback` (`agent-code-chat.tsx:163-184`) y `input` vive en estado de `AgentCodeChat`: **cada tecla en el composer crea un `handleEditMessage` nuevo y rompe el memo de todos los mensajes**. A ello se suman valores de contexto inline (`value={{...}}` en `CommentableAgentResponse:417` y `MarkdownPreview:329`) y `.filter()` por bloque en el render (`agent-conversation.tsx:202`). |

Hallazgos adicionales que condicionan el diseño (no están en el reporte y abaratan o protegen el refactor):

1. **`useAgentConversationScroll` solo usa `items.length`** (`use-agent-conversation-scroll.ts:97,104,112,178`),
   no el contenido de `items`. Basta con pasarle el número de bloques.
2. **`serialize-comments.ts` y `response-comments.ts` son lógica pura viviendo en el sitio equivocado**:
   `serialize-comments.ts` está en `components/code/file-browser/serialize-comments.ts` y solo
   formatea `PendingComment[]`; `response-comments.ts` (`responseCommentTargets` y
   `findOrphanedResponseComment`) importa tipos desde `components/`. Pueden vivir en `lib/` sin dependencias de componentes.
3. **`SubagentToolLink` y los enlaces `file:`/Artifact necesitan el `sessionId` de la conversación mostrada, no el de `params`**:
   en la ruta de Subagent (`/agent/code/[project]/[sessionId]/subagent/[subSessionId]`), el param `sessionId` es el del **padre**, mientras que hoy `FileBrowserProvider` recibe `subSessionId` y `useFileBrowserIds()` devuelve ese `subSessionId` (`tool-call-detail.tsx:111-115` lo pasa como `parentSessionId` para sub-subagents y `coding-agent-markdown-anchor.tsx:60,73` construye `fileViewHref`/`artifactViewHref` con él). Un cambio ingenuo a `useParams().sessionId` introduciría un bug: hay que pasar el ID explícito de la conversación de la vista.
4. **Las Response Comments solo se activan en Turn completado**: `AgentMessage` solo pasa `messageId` a `AgentResponse` cuando `responseTurnNumber !== undefined` (`agent-message.tsx:94-98`), y `responseCommentTargets` solo marca la última respuesta assistant no vacía de un Turn cerrado (la última únicamente cuando `!isRunning`, salvo que un nuevo Message de usuario la cierre antes). Por tanto, un render propio de líneas de código para el modo comentable de respuestas corre sobre mensajes **estables**, nunca sobre el token-streaming activo.

---

## Diagramas finales

### 1. Contexto dentro de la revisión de arquitectura

```mermaid
flowchart LR
  C3["3 · Seam Bridge-Worker (ADR 0016)"] --> C4["4 · Bridge y bootstrap (ADR 0018)"]
  C4 --> C5["5 · Workspace del Worker (ADR 0017)"]
  C5 --> C6["6 · Rama e identidad en Worker (ADR 0019)"]
  C6 --> C1["1 · Store de sesión y composer (ADR 0020)"]
  C1 --> C2["2 · File Browser, proyección cliente y Markdown comentable (esta spec)"]
  classDef done fill:#ecfdf5,stroke:#059669,color:#065f46;
  classDef target fill:#e0e7ff,stroke:#4f46e5,color:#1e3a8a;
  class C1,C3,C4,C5,C6 done;
  class C2 target;
```

### 2. Situación actual (`as-is`, verificada)

```mermaid
flowchart TB
  SS["CodingAgentSessionStore (existe, ADR 0020)"] --> Hook["useCodingAgent (adaptador React)"]
  Hook --> GI["groupItems → AgentItem[] (incluye reasoning y assistant sin texto)"]
  GI --> Chat["AgentCodeChat (estado input y handleEditMessage sin useCallback)"]
  GI --> Conv["AgentConversation"]
  Conv --> BC["buildConversationBlocks → ConversationBlock[]"]
  Conv --> RCT["responseCommentTargets (otro recorrido sobre items)"]
  Chat -->|"discardedCount calculado sobre items"| Banner["Banner de Message Edit"]
  BC -->|"atenuado por indice de blocks"| Dim["Bloques atenuados (no coincide con el conteo)"]
  Conv --> AM["AgentMessage (memo roto por onEditUserMessage nueva cada tecla)"]
  AM --> CAR["CommentableAgentResponse"]

  FBP["FileBrowserProvider: scope + pathStack + activeFile + pendingComments"] -->|"useFileBrowser"| Chat
  FBP -->|"useFileBrowserIds"| Tools["ToolCallDetail y enlaces"]
  FBP --> CAR
  FBP --> Anc["CodingAgentMarkdownAnchor"]
  L1["AgentCodeChatLayout"] --> FBP
  L2["FileBrowserPage (/files)"] --> FBP
  L2 --> DLS["DeepLinkSync (useEffect → applyLocation)"] --> FBP
  L3["SubagentSessionView (solo lectura)"] -->|"montaje obligado"| FBP

  FBV["FileBrowserView y CodeViewFrame"] --> MP["MarkdownPreview"]
  CAR --> ParserR["parseMarkdownIntoBlocks + N bloques Streamdown"]
  CAR --> Obs["MutationObserver decorando pre y spans de Streamdown"]
  MP --> Mk["marked.lexer: 1 Response por bloque + CodeViewLine Shiki"]
  CAR --> CC["CommentComposer (portal a document.body)"]
  MP --> CC

  classDef leak stroke:#dc2626,stroke-width:2px,color:#991b1b;
  class FBP,DLS,Obs,Dim,AM leak;
```

### 3. Arquitectura propuesta (`to-be`, forma final acordada en URL y comentarios)

```mermaid
flowchart TB
  SS["CodingAgentSessionStore (ADR 0020, intacto)"] --> Hook["useCodingAgent (adaptador React fino)"]
  Hook -->|"projection memoizada"| TP["TranscriptProjector: projectTranscript (función pura de una pasada)"]
  TP --> Conv["AgentConversation (recibe blocks ya proyectados + mapa estable de comentarios)"]
  Conv --> AM["AgentMessage (memo restaurado con callbacks estables)"]

  subgraph URLBox["Navegación del File Browser — única fuente de verdad: la URL"]
    URL["/files?scope=...&dir=...&file=..."]
    PL["parseFileBrowserLocation (helper puro y validado)"]
    URL --> PL
    PL --> FBV["FileBrowserView (vista pura derivada de searchParams, sin store de navegación)"]
    FBV -->|"Link y router.push (Atrás/Adelante nativos)"| URL
  end

  subgraph PCB["Alcance de sesión — PendingCommentsStore (independiente de la URL)"]
    PCS["PendingCommentsStore (snapshot inmutable + índices precalculados byMessageId y byFileAndLine)"]
    LS["localStorage (coding-agent:comments:sessionId, lectura síncrona al crear)"]
    PCS <--> LS
  end

  PCS --> Chat2["AgentCodeChat (submit, serializeComments, clear y PendingCommentsBar)"]
  PCS --> Conv
  PCS --> FBV

  subgraph CM["Un único módulo profundo y presentacional (controlado)"]
    CMD["CommentableMarkdown (1 parser Streamdown, anclas startLine/endLine, código JSX con cabecera+copiar, 0 MutationObserver, sin CommentComposer)"]
  end
  AM -->|"CommentComposer de respuesta"| CMD
  FBV -->|"CodeViewFrame: 1 CommentComposer (Raw/Diff/Preview)"| CMD
  AM -->|"upsert/remove"| PCS
  FBV -->|"upsert/remove"| PCS

  IDS["CodingAgentSessionIdsProvider (estático project + sessionId en Chat, /files y Subagent)"] --> Anc2["CodingAgentMarkdownAnchor (Link puro), SubagentToolLink y TurnFilesChanged"]
  Anc2 -->|"href generado por file-links"| URL

  classDef deep fill:#0f172a,stroke:#0f172a,color:#ffffff;
  class TP,PCS,CMD deep;
  classDef src fill:#e0e7ff,stroke:#4f46e5,color:#1e3a8a;
  class URL src;
```

### 4. Secuencia de navegación y comentarios con URL pura (decisiones D1 + D2)

```mermaid
sequenceDiagram
  actor Usr as Usuario
  participant R as Link y Router nativo
  participant Url as URL (/files?scope&dir&file)
  participant V as FileBrowserView
  participant P as PendingCommentsStore
  participant S as localStorage

  Note over P,S: Al montar en cliente, P lee S síncronamente una vez por sesión
  P->>S: Lectura inicial de borradores
  Note over P: Snapshot ya poblado, sin ventana vacía ni useEffect

  Usr->>R: Click en archivo, Note Link o carpeta
  R->>Url: Navega con router.push a nueva href
  Url->>V: Nuevos searchParams derivan la nueva vista
  Note over P: No se recrea ni recibe eventos, conserva sus comentarios

  Usr->>V: Comenta una línea del archivo abierto
  V->>P: upsert(comentario de archivo)
  P->>S: Persiste y publica snapshot con índices estables

  Usr->>R: Botón Atrás del navegador
  R->>Url: URL anterior (carpeta o archivo previo)
  Url->>V: Vuelve la vista anterior
  Note over P,V: Los comentarios siguen visibles e intactos
```

---

## Solution

Cinco piezas cohesionadas, todo dentro de `packages/chatbot` (Coding Agent UI). Ninguna toca
Worker, protocolo AG-UI ni rutas BFF.

### 1. Proyector de transcripción del cliente en una pasada (`TranscriptProjector`)

Nuevo módulo puro, sin React ni DOM: `lib/features/code/transcript-projector.ts`.

**Entrada** (`ProjectTranscriptArgs`):

- `messages: readonly Message[]` (de `PublicSnapshot.messages` del store de sesión)
- `toolErrors`, `toolTimings`, `turnFiles: TurnFilesMap`, `isRunning: boolean`, `project?: string`,
  `enableResponseComments?: boolean` (por defecto `true`; `useCodingAgent` pasa `!isReadonly` para
  que las vistas de Subagent nunca emitan `commentTarget` ni intenten activar respuestas comentables)

**Salida** (`TranscriptProjection`, estructura inmutable):

- `blocks: readonly TranscriptBlock[]` — unión discriminada de **tres** variantes, alineada con
  lo que realmente pinta la UI:
  - `{ kind: "user"; id: string; message: Message }`
  - `{ kind: "cycle"; id: string; cycle: ReActCycle }` (`ReActCycle` conserva `originMessageId` y `steps` de reasoning/tool)
  - `{ kind: "response"; id: string; message: Message; commentTarget?: { turnNumber: number } }`
- `turnFilesByBlockId: ReadonlyMap<string, readonly TurnChangedFile[]>`: qué lista de
  `TurnChangedFile` va en qué `block.id`, resuelto en la misma pasada en lugar del bucle
  inverso de `agent-conversation.tsx:112-124`.
- Reglas que el proyector **debe preservar exactamente** (son comportamiento vivo cubierto por tests):
  - El pairing de `tool` con su `toolCall` por `toolCallId` y la construcción de `ToolCallGroup`
    con `describeToolCall`, `toolErrors` y `toolTimings` (lo que hoy hace `group-items.ts`),
    conservando el descarte de mensajes `tool` huérfanos (ya sin necesidad de `console.debug` por render).
  - La partición en ReAct Cycles frente a prosa de assistant (`react-cycles.ts:82-116`) y el
    helper `assistantOriginId` (`REASONING_SUFFIX`) para que `turnFiles` anclados a mensajes
    reasoning-only sigan apareciendo en el bloque correcto (ver ADR 0019 y `react-cycles.test.ts`).
  - Solo existen bloques que pintan algo: los mensajes assistant sin texto y sin `toolGroups`
    **no** generan un bloque vacío (hoy `AgentMessage` devuelve `null` para ellos).
  - `commentTarget` solo se asigna cuando `enableResponseComments !== false` y únicamente al **último**
    `response` de un Turn con contenido no vacío y Turn cerrado (misma regla que
    `responseCommentTargets` de `response-comments.ts`, incluido el `turnNumber` empezando en 1 y
    cerrando turno al llegar un nuevo `user` o al quedar `!isRunning`). Los bloques `response`
    intermedios siguen renderizándose como prosa normal, pero **sin** habilitar Response Comment.

**Selector compartido de Abandoned Branch (mismo módulo, puro)**:

- `selectAbandonedBranch(projection, editingMessageId)` devuelve
  `{ editedBlockIndex, isAbandoned(blockIndex), discardedMessageCount }` (o un conjunto/rango
  explícito `abandonedRange` + `discardedMessageCount`).
- Tanto el banner de `AgentCodeChat` (`edit-message-banner`) como el atenuado
  `data-abandoned` de `AgentConversation` consumen **esta única función sobre `projection.blocks`**.
- `discardedMessageCount` se define de forma explícita y coherente con lo que ve el usuario:
  número de bloques `user` + `response` posteriores al bloque `user` editado (los Messages
  visibles que pasan a la Abandoned Branch), excluyendo bloques `cycle` del conteo para que el
  texto *"N later messages will be discarded on send"* siga significando messages. La
  atenuación cubre exactamente el sufijo completo `blocks` posterior a `editedBlockIndex`
  (incluidos sus ciclos ReAct; si un turno posterior solo contuvo un bloque `cycle` sin `response`,
  ese ciclo se atenúa visualmente aunque `discardedMessageCount` solo cuente mensajes `user` +
  `response`). Un test puro verifica que para transcripciones con varios ciclos y reasoning por
  Turn el conteo del banner corresponde a los bloques de mensaje atenuados.
- `findOrphanedResponseComment` migra su firma de `AgentItem[]` a `TranscriptProjection` (comprobando
  los bloques `block.kind === "response"`).

**Cambio en el adaptador `useCodingAgent` (ADR 0020)**:

- `UseCodingAgentResult` y `ReadonlyCodingAgentResult` **sustituyen `items: AgentItem[]` por
  `projection: TranscriptProjection`**, calculada con un único `useMemo` sobre
  `[state.messages, state.toolErrors, state.toolTimings, state.turnFiles, state.isRunning, project, isReadonly]`
  con `enableResponseComments: !isReadonly`.
- `group-items.ts` deja de llamarse desde el adaptador: su lógica de pairing queda absorbida
  (como helper interno del proyector, sin exponer `AgentItem[]` como contrato público del hook).
  Los tests puros de pairing de `group-items.test.ts` se conservan apuntando al módulo interno o
  al proyector según su seam.
- `useAgentConversationScroll` pasa a recibir `{ blockCount: number }` (es el único dato de
  `items` que usaba) y `AgentConversation` le pasa `projection.blocks.length`.
- `SubagentSessionView` consume `projection` del modo `readonly` y se lo pasa a `AgentConversation`.

### 2. URL como única fuente de verdad de la navegación del File Browser (D1)

**Contrato de URL** en `/agent/code/[project]/[sessionId]/files` (se mantiene la ruta existente,
sin nuevas rutas dinámicas):

- `scope`: `"uncommitted"` (default si falta) o `"tree"`.
- `file`: ruta relativa POSIX al Repository validada con `isSafeRelativePath` (opcional).
  En `scope=tree` abre la vista de archivo/preview; en `scope=uncommitted` abre su diff.
- `dir`: carpeta relativa validada (opcional) para el directorio cuyo listado se muestra en el
  árbol cuando no hay archivo abierto. Regla de resolución canónica sin ambigüedad:
  - En `scope=uncommitted`, `dir` se ignora siempre (el listado de cambios no tiene jerarquía de carpetas).
  - En `scope=tree`, cuando `file` está presente, **`effectiveDir` es siempre `dirname(file)`** y el
    builder canónico **omite `dir`** de la URL (`?scope=tree&file=a/b/c.md`), evitando tanto
    parámetros redundantes como estados contradictorios (`?dir=docs&file=src/foo.ts`). Cuando `file`
    está ausente, `effectiveDir = location.dir ?? ""`.
  - Los **breadcrumbs se derivan siempre de `effectiveDir`** (no existe `pathStack` en ningún store).
  - Acciones de navegación: `openFile(path)` navega a `?scope=tree&file=<path>` (o `?scope=uncommitted&file=<path>`),
    `openDir(dir)` navega a `?scope=tree&dir=<dir>` (limpiando `file`), y `closeFile` navega a
    `?scope=tree&dir=<dirname(file)>` (o `?scope=tree` si está en raíz; `?scope=uncommitted` en diff).

**Helpers puros** (en `lib/features/code/file-browser/file-links.ts`, que ya es módulo puro
importable desde RSC, o en un `file-browser-location.ts` puro reexportado desde ahí):

- `FileBrowserLocation { scope: FileBrowserScope; dir: string; file: string | null }` (tipo de salida normalizado).
- `parseFileBrowserLocation(searchParams)` → normaliza y valida `scope`, `file`, `dir` (descarta
  o sanea traversal `..`, rutas absolutas, `\` y `\0` usando la lógica de `isSafeRelativePath`;
  entradas inválidas degradan al listado raíz de su scope en vez de romper la página).
- `fileBrowserLocationHref(project, sessionId, location)` como builder único, con wrappers de
  conveniencia `fileViewHref` y `diffViewHref` actualizados para emitir URLs canónicas y
  `dirViewHref(project, sessionId, dir)` para carpetas.
- `breadcrumbsForLocation(project, sessionId, location)` → array `{ label, href }[]` listo para `<Link>`.

**Componentes y navegación nativa**:

- `FileBrowserPage` y `FileBrowserView` leen la ubicación con `useSearchParams()` en cliente
  (parseada con `parseFileBrowserLocation`), de modo que **Atrás/Adelante, deep links y cambios
  de query en la misma ruta** se reflejan de inmediato sin esperar round-trip de Server Component.
  La página RSC `files/page.tsx` sigue cargando `capabilitiesProfile` en servidor, valida los
  `searchParams` con el mismo parser puro para el primer render SSR y deja de usar un estado
  `initialLocation` que luego diverge.
- Los controles de navegación se convierten en enlaces/acciones de URL:
  - `FileListItem` (archivos y carpetas), `Breadcrumbs` y `ScopeTabs` usan `<Link href={...}>`
    (o `router.push` donde la interacción no sea un `<a>`, p. ej. botón atrás interno del visor).
    Los estados deshabilitados (`ScopeTabs` cuando `!isGitRepo` o `FileListItem` para archivos
    borrados sin diff) siguen renderizando un `<button disabled>` no navegable en vez de un `<a>`.
  - Se usa `router.push` por defecto al abrir archivo, cambiar scope o entrar en carpeta → el
    botón Atrás del navegador recorre los pasos anteriores. Solo se usa `router.replace` para
    canonicalizar una URL con parámetros inválidos, sin duplicar entradas de historial.
  - Los cambios locales de vista dentro de un archivo (`Raw` / `Preview` en `CodeViewFrame`)
    permanecen en estado local del componente (no ensucian el historial del navegador).
- **Qué se borra**: `file-browser-provider.tsx` completo (`FileBrowserStore`, `FileBrowserProvider`,
  `useFileBrowser`, `useFileBrowserIds`, `applyLocation`), `DeepLinkSync` en `file-browser-page.tsx`
  y el `eslint-disable` de `exhaustive-deps` asociado.
- **Reemplazo para los consumidores de IDs que no son navegación**:
  - Nuevo contexto estático mínimo `CodingAgentSessionIdsProvider` (`{ project, sessionId }`, sin
    store, sin estado mutable, memorizado por valor) colocado en las **tres** vistas:
      - `AgentCodeChatLayout`: `project` y `sessionId` de la sesión principal.
      - `FileBrowserPage` (`/files`): `project` y `sessionId` (necesario para `CodingAgentMarkdownAnchor`
        en previews `.md`, `CodeViewFrame`/`MarkdownToSessionModal` y las vistas del File Browser).
      - `SubagentSessionView`: `project` y `sessionId = subSessionId` (la conversación que se está
        viendo, preservando el comportamiento actual para `SubagentToolLink`, `TurnFilesChanged` y
        enlaces `file:`/Artifact).
  - `tool-call-detail.tsx` y `turn-files-changed.tsx` usan `useCodingAgentSessionIds()` (con
    degradación segura si falta provider en tests aislados) en vez de `useFileBrowserIds()` /
    `useFileBrowser()`. `FileBrowserView`, `FileCodeView`, `DiffCodeView` y `CodeViewFrame` reciben
    `project`/`sessionId` por props o vía `useCodingAgentSessionIds()`.
  - `coding-agent-markdown-anchor.tsx` deja de llamar a `useFileBrowser()`: usa
    `useCodingAgentSessionIds()` (o props) para `fileViewHref`/`artifactViewHref`. Los `Note Link`
    se renderizan como **`<Link href={url}>` puro, sin `onClick` custom ni `preventDefault`**:
    al ser la URL la única fuente de verdad, un Link same-route normal actualiza la vista y un
    segundo clic o un Ctrl/Cmd+click se comportan de forma nativa. `NoteLinkOriginProvider` puede
    mantenerse como contexto de solo lectura de `path` o pasarse por prop dentro de `CommentableMarkdown`.

### 3. `PendingCommentsStore` con alcance de sesión (D2)

**Dominio de comentarios en `lib/`** (elimina la dependencia invertida `lib` → `components` y
`chat` → `file-browser`):

- Nuevo directorio `lib/features/code/pending-comments/` con:
  - `types.ts`: `LineRange`, `FilePendingComment`, `ResponsePendingComment`, `PendingComment`,
    `isResponseComment` (movidos desde `components/code/file-browser/types.ts`; los tipos que
    sigan necesitando File Browser se reexportan o importan desde `lib`).
  - `serialize-comments.ts`: movido tal cual desde `components/code/file-browser/serialize-comments.ts`
    (formato de salida byte-idéntico; protegido por `serialize-comments.test.ts`).
  - `response-comment-helpers.ts` (o dentro del store/proyector según su naturaleza):
    `findOrphanedResponseComment(projection, comments)` (misma regla actual, ahora sobre
    `TranscriptProjection`; `responseCommentTargets` queda absorbido por el `TranscriptProjector` y
    deja de ser un recorrido independiente en la UI).

**Store libre de framework** en `lib/features/code/pending-comments-store/`:

- Factory `createPendingCommentsStore(sessionId, deps?)` con interfaz estrecha:
  `subscribe(listener)`, `getSnapshot()`, `getServerSnapshot()`, `upsert(comment)`,
  `remove(id)`, `clear()`.
- `PendingCommentsSnapshot` inmutable contiene la lista ordenada `comments` **y los índices ya
  construidos**, recalculados una sola vez por mutación de comentarios (nunca en el render de cada bloque):
  - `byMessageId: ReadonlyMap<string, readonly ResponsePendingComment[]>` (para que `AgentMessage`
    reciba un array con referencia estable o un mapa compartido, restaurando la memoización).
  - `byFile: ReadonlyMap<string, readonly FilePendingComment[]>` y
    `byFileAndStartLine: ReadonlyMap<string, ReadonlyMap<number, FilePendingComment>>` (para marcas en File Browser).
  - `countByFile: ReadonlyMap<string, number>` (badges del árbol de archivos, hoy calculados en `file-browser-view.tsx:114-121`).
- Reglas de persistencia y deduplicación **idénticas a hoy**:
  - Clave `coding-agent:comments:<sessionId>` en `localStorage`.
  - `upsert` reemplaza si coincide `id` o `sameAnchor` (para `response`: `messageId` +
    `startLine` + `endLine`; para archivo: `file` + `startLine` + `endLine` — mover `sameAnchor`
    a `lib/features/code/pending-comments/`). Cuando se edita un comentario heredado de una sola
    línea (`start=end`) desde un bloque con rango `start..end` (D6), el llamador preserva
    `existing.id` para que `upsert` lo reemplace por `id` sin duplicarlo.
  - Escritura tolerante a errores de cuota/almacenamiento y parseo defensivo de JSON inválido
    (mismo comportamiento resiliente que `loadComments`/`persistComments` actuales).
  - Inyectable `storage` (y clave/namespace por defecto el actual) en `deps` para tests unitarios
    en entorno node sin jsdom.
- **Sin `useEffect` de hidratación ni parpadeo al navegar**: el store se instancia de forma perezosa
  en cliente (patrón `storeRef` con `key` por `sessionId`, como `use-coding-agent.ts` de ADR 0020) y
  **lee `localStorage` síncronamente en su constructor**. `getServerSnapshot()` devuelve un snapshot
  vacío constante y compartido: con `useSyncExternalStore`, React usa `getServerSnapshot()` en SSR y
  en la pasada de hidratación (evitando hydration mismatch) y pasa de inmediato a `getSnapshot()` ya
  poblado en cliente, y en navegaciones cliente entre Chat y `/files` el primer render ya monta con
  los comentarios cargados. **Invariante:** ningún consumidor lee `store.getSnapshot()` directamente
  en render fuera de `useSyncExternalStore`.

**Adaptador React y montaje**:

- `PendingCommentsProvider` (`components/code/comments/pending-comments-provider.tsx`) +
  hook `usePendingComments()` (`subscribe`/`getSnapshot` vía `useSyncExternalStore` y comandos).
- Se monta **solo donde hay comentarios de sesión editables**:
  - `AgentCodeChatLayout` (chat principal) para `sessionId`.
  - `FileBrowserPage` (`/files`) para `sessionId` (al estar `/files` en una ruta distinta del chat,
    se crea una instancia nueva al entrar que lee síncronamente lo persistido por la instancia
    anterior en `localStorage` — sin duplicación simultánea en la misma página y sin estado perdido).
- `SubagentSessionView` **no** monta `PendingCommentsProvider` ni nada equivalente: su conversación
  ya es de solo lectura sin comentarios.
- `AgentCodeChat` sustituye `useFileBrowser()` por `usePendingComments()` (lee `snapshot.comments`
  y llama a `clear()` tras submit exitoso, conservando la guarda de `findOrphanedResponseComment`
  en `handleSubmit`). `PendingCommentsBar` se mueve a `components/code/comments/pending-comments-bar.tsx`
  y consume `usePendingComments()` en vez de `useFileBrowser()`.

### 4. Un único módulo `CommentableMarkdown` presentacional y profundo

Nuevo componente en `components/code/commentable-markdown.tsx` (con helpers puros en
`lib/features/code/markdown-comment-blocks.ts`). Sustituye a la parte comentable de
`MarkdownPreview` y a **todo** `commentable-agent-response.tsx`.

**Interfaz estrictamente controlada y agnóstica del dominio del comentario** (no importa
`PendingCommentsStore`, ni `usePendingComments`, ni `CommentComposer`, ni tipos de archivo/sesión,
ni monta portales a `document.body`):

- `content: string`
- `commentedStartLines: ReadonlySet<number>` y `selectedLine: number | null` — solo lo necesario
  para pintar el estado visual de marcadores y líneas seleccionadas.
- `onSelectRange: (range: LineRange, anchorEl: HTMLElement | null, align?: CommentPopupAlign) => void`
  — emite la selección de rango `{ start, end }` al contenedor.
- `showCodeLineNumbers?: boolean` (`true` en File Browser preview para coincidir con la vista Raw;
  `false` en respuestas del chat para no introducir salto visual frente al streaming).
- `noteLinkBasePath?: string` (el `containerPath` actual), `tokensByLine?: Map<number, ThemedToken[]>`
  para el resaltado Shiki inicial de código y `className?: string` para el contenedor externo.
- **Propiedad de `CommentComposer`**: queda fuera de `CommentableMarkdown`, en cada contenedor de
  superficie:
  - `CodeViewFrame` mantiene **una única instancia** de `CommentComposer` y un solo estado
    `selectedAnchor` (con `LineRange`) que sirve tanto a Raw/Diff como a Markdown Preview,
    limpiándose al alternar `Raw`/`Preview`.
  - `AgentResponse` (cuando `messageId` y `turnNumber` están presentes) monta `CommentComposer` para
    respuestas completadas y traduce `onSave`/`onRemove` a `PendingCommentsStore` (preservando
    `existing.id`). Ambas superficies pueden compartir un helper pequeño de toggle de selección.

**Modelo unificado de anclas** (compatible sin migración con `PendingComment`):

- Toda selección produce `{ startLine, endLine }` 1-indexed inclusivo (una línea = `startLine === endLine`).
- Línea de código (dentro de un fence no-Mermaid): `{ startLine: L, endLine: L }`.
- Ítem de lista o fila de tabla concreto (vía posición mdast `node.position.start.line` relativa
  al bloque, reutilizando la idea de `line-comments.tsx`): ancla esa línea exacta `L`.
- Marcador general o doble clic en bloque no-código (párrafo, heading, tabla, lista): ancla el
  rango completo del bloque `{ startLine: block.start, endLine: block.end }`.
  - Nota de unificación: hoy MarkdownPreview guarda solo `block.lineNumber` como `start=end` y
    respuestas guarda el rango completo. Se adopta el **rango del bloque** en ambas superficies
    porque `serialize-comments.ts` ya imprime `Line X` cuando `startLine === endLine` y
    `Lines X-Y` cuando es rango, y `sameAnchor` ya compara por `(startLine, endLine)`. Un
    comentario antiguo guardado como `start=end=L` sigue casando por su `startLine` en el índice
    y se puede editar/borrar normalmente (se especifica y prueba esta compatibilidad).
- Fences de lenguaje `mermaid`: se excluyen del anclaje por línea de código y conservan el
  tratamiento actual de respuestas (bloque diagrama sin `data-line` de código; en preview de
  archivo se mantiene su comportamiento visible cubierto por `pele-mermaid-block.test.tsx` /
  `markdown-preview.test.tsx`).

**Renderizado unificado y sin `MutationObserver`**:

- **Un solo parser de bloques**: `parseMarkdownIntoBlocks` de Streamdown (el mismo que usa
  internamente `<Response>` para renderizar `<Block index={...}>`, garantizando correspondencia
  1:1 por índice sin desfase). Helpers puros compartidos en `lib/features/code/markdown-comment-blocks.ts`
  para `codeRange`, `classifyBlock` y `isHeadingSource` (hoy duplicados en `markdown-preview.tsx`
  y `commentable-agent-response.tsx`), con offsets de línea calculados avanzando desde la última
  posición conocida en una sola pasada O(n) sobre `content` (en vez de recomputar
  `content.slice(0, start).split("\n")` por bloque, que hoy es O(n²) en documentos largos).
- **Una sola instancia de `<Response>`** con un `BlockComponent` propio (`CommentableBlock`) y
  `components` compartidos (incluyendo `CodingAgentMarkdownAnchor`), en vez de montar N
  `<Response>` por documento como hace `MarkdownPreview`. El wrapper visual de bloque comentable
  (clases `commentableBlockClass`, marcador con icono `MessageSquare`, atributos
  `data-comment-anchor`, `data-commented`, `data-selected`, margen de heading inicial unificado)
  existe **una sola vez**.
  - **Restricción crítica de `<Response>` (`components/chat/response.tsx:47`)**: `<Response>` está
    memoizado estrictamente por `prevProps.children === nextProps.children` e ignora cambios de
    otras props si `content` no cambia. Por tanto, todo estado que cambia con el mismo `content`
    (`commentedStartLines`, `selectedLine`, `onSelectRange`, `showCodeLineNumbers` y los tokens
    Shiki asíncronos de `useCodeBlockTokens`) **debe viajar vía React Context** (con valor
    memoizado en `useMemo`) hasta `CommentableBlock`.
- **Bloques de código con líneas ancladas desde JSX**: los fences no-Mermaid de nivel superior se
  renderizan con un único componente de bloque propio que:
  - incluye siempre una **cabecera ligera con lenguaje + botón de Copiar** (evitando cualquier
    regresión funcional al terminar el turno en el chat y mejorando también la preview `.md`),
  - emite explícitamente cada línea de código como un elemento React con su número de línea fuente
    real (`data-line-number={sourceLine}` y handlers de click/teclado/doble clic declarativos),
    mostrando u ocultando el gutter numérico según `showCodeLineNumbers`.
  Cero `MutationObserver`, cero `querySelectorAll` sobre `pre[data-streamdown=...]` y cero
  emparejamiento por índice de DOM. Justificación de coste (hallazgo 4): las Response Comments solo
  activan este modo en mensajes de Turn completado (estáticos), y en File Browser es un documento
  abierto ya cargado — el streaming en vivo sigue usando `<Response>` sin coste extra.
- Eliminados al completar la adopción: `commentable-agent-response.tsx`, `line-comments.tsx`
  (su contexto de anclaje queda absorbido internamente por `CommentableMarkdown`), y
  `markdown-preview.tsx` pasa a ser un wrapper fino o se sustituye directamente en
  `CodeViewFrame` por `CommentableMarkdown` (se prefiere sustituir en `CodeViewFrame` y borrar
  `markdown-preview.tsx` para no mantener dos puntos de entrada, migrando `markdownBlocks` a los
  helpers puros compartidos si aún se usa para otros cálculos — verificar `code-view-frame.test.tsx`).

### 5. Cableado de conversación sin fugas de render ni imports invertidos

- `AgentConversation` pasa a recibir `projection: TranscriptProjection` (en vez de `items`) y
  opcionalmente `responseCommentsByMessageId` (mapa estable procedente de `PendingCommentsStore`)
  en lugar de filtrar `responseComments` dentro del `.map()` en cada render.
- `AgentMessage` recibe sus props ya resueltas por bloque (sin `.filter()` nuevo en el JSX).
- **Aislamiento del estado del composer respecto a la conversación**: el estado volátil del borrador
  (`input`, `files`, `selectedSkills`, `attachmentError` y `usePromptRefiner`) se aísla en un
  subcomponente de composer por debajo de `AgentCodeChat` (o coordinando la entrada en modo
  Message Edit sin que `input` viva en el padre de `AgentConversation`), de modo que **teclear en el
  composer no re-renderiza `AgentConversation`, `AgentMessage`, `ReActCycleView` ni
  `TurnFilesChanged`**, y `onEditUserMessage` mantiene referencia estable (`useCallback` sin
  depender de `input`/`files`/`selectedSkills`).
- `AgentMessage` deja de importar `ResponsePendingComment` desde `./file-browser/types` (importa
  desde `lib/features/code/pending-comments/types`). `response-comments.ts` deja de importar de
  `components/`. `TurnFilesChanged` deja de llamar a `useFileBrowser()` y usa
  `useCodingAgentSessionIds()`.
- Tests existentes que hoy envuelven en `FileBrowserProvider` o mockean `file-browser-provider`
  se actualizan al `PendingCommentsProvider` real (con `localStorage` de jsdom limpio por test) y/o
  al `CodingAgentSessionIdsProvider` estático. Esto sigue ADR 0013: preferir providers reales
  sobre `vi.mock` de módulos internos.

---

## Decisiones de diseño

- **D1 — La URL es la única fuente de verdad de la navegación del File Browser (acordada con el
  operador).** Criterio del operador: *«con eso conseguiríamos dos cosas: 1) consistencia y 2)
  navegación más natural posibilitando el uso de la navegación nativa»*. No existe store de
  navegación duplicado ni `DeepLinkSync`; breadcrumbs derivados; `dir` en query param para que
  navegar carpetas también sea navegable con Atrás/Adelante y compartible por URL.
- **D2 — `PendingCommentsStore` separado con alcance de sesión, independiente de la URL (acordada
  en la conversación de diseño).** La navegación se vuelve stateless respecto a los comentarios:
  cambiar de archivo, de carpeta o usar Atrás nunca recrea ni rehidrata el store de comentarios.
  Carga síncrona desde `localStorage` en cliente (sin ventana vacía) y persistencia en cada mutación
  bajo la misma clave `coding-agent:comments:<sessionId>`.
- **D3 — El proyector del cliente es una función pura `projectTranscript` y reemplaza `items`
  por `projection` en `useCodingAgent` (acordada con el operador).** Recibe
  `enableResponseComments: !isReadonly` para que las vistas de Subagent no emitan `commentTarget`,
  y `findOrphanedResponseComment` migra a `TranscriptProjection`. Alternativa descartada: mantener
  `items` además de `projection` — dejaría dos representaciones paralelas y conservaría la puerta a
  conteos divergentes como el bug actual de Message Edit. El único fichero de tests del hook que lee
  la propiedad `.items` hoy es `use-coding-agent.readonly.test.tsx` (1 fichero), por lo que el radio
  de cambio en tests de hook es pequeño.
- **D4 — Contexto estático `CodingAgentSessionIdsProvider` para los enlaces que necesitan
  `{ project, sessionId }` (acordada con el operador).** Montado en `AgentCodeChatLayout`,
  `FileBrowserPage` y `SubagentSessionView` (donde `sessionId = subSessionId`), consumido por
  `CodingAgentMarkdownAnchor`, `ToolCallDetail` (`SubagentToolLink`), `TurnFilesChanged` y las
  vistas del File Browser. Alternativa descartada: `useParams()` directo — en la ruta de Subagent
  `params.sessionId` es la sesión padre y rompería los enlaces de la vista del subagente.
- **D5 — `CommentableMarkdown` estrictamente controlado, agnóstico del tipo de comentario, con
  parser único de Streamdown y bloques de código JSX con cabecera+copiar (acordada con el operador).**
  `CommentableMarkdown` no monta `CommentComposer` (vive en `CodeViewFrame` para Raw/Diff/Preview y
  en `AgentResponse` para respuestas); todo estado dinámico (comentarios, selección, tokens Shiki)
  viaja por React Context para atravesar el `memo` de `<Response>`. Los bloques de código JSX
  incluyen siempre cabecera ligera con lenguaje y botón de copiar, con `showCodeLineNumbers` (`true`
  en File Browser, `false` en respuestas del chat) para evitar saltos visuales al cerrar un turno.
- **D6 — Unificación de la ancla de bloque no-código como rango `{ startLine, endLine }` del
  bloque en ambas superficies (acordada con el operador).** Sin migración de datos: la clave
  `startLine` y el formato persistido de `PendingComment` no cambian; al editar un comentario previo
  de una sola línea (`start=end`), los contenedores preservan `existing.id` para que `upsert` lo
  actualice sin duplicarlo.
- **D7 — ADR 0021 y ajuste menor de `CONTEXT.md` al cierre (acordada con el operador).** ADR 0021
  registra los tres módulos/seams (proyección pura única de presentación, URL como única fuente de
  verdad del File Browser separada de `PendingCommentsStore`, y `CommentableMarkdown` único) y la
  nota de actualización en ADR 0020 indicando que el adaptador expone `projection` en lugar de
  `items`. En `CONTEXT.md` solo se afinan las definiciones existentes de **File Browser** (su
  navegación vive en la URL) y **Coding Agent UI** (incluye proyector de presentación y store de
  comentarios) sin introducir sinónimos en español ni aliases.

---

## Zona protegida e invariantes

1. **Identidad de mensajes y Message Edit (ADR 0015 y ADR 0019)**: el rewind se sigue pidiendo
   por el `message.id` persistido del mensaje de usuario editado; no cambian las llamadas RPC,
   el `sendMessage` del store headless (ADR 0020), ni la poda de `turnFiles` en el servidor.
   Solo cambia la coherencia entre el contador del banner y los bloques visualmente atenuados.
2. **Proyección de rama en el Worker (ADR 0019)**: `BranchTranscriptProjector` del paquete
   `coding-agent` no se toca. Las reglas de anclaje de `turnFiles` en la conversación se
   verifican con tests de regresión (incluidos ciclos que terminan en tool calls y mensajes
   reasoning-only).
3. **Colas y reenganche (ADR 0007 y spec de ADR 0020)**: Pending Message, Steering, cursor,
   reconexión 409 y `/connect` no se tocan. Las suites `use-coding-agent.{guards,lifecycle,rehydration,ssr,ssr-seed,optimistic-reconciliation}`
   deben seguir pasando sin cambiar sus aserciones.
4. **Compatibilidad de comentarios existentes en el navegador**: ningún usuario pierde borradores
   guardados en `localStorage` bajo `coding-agent:comments:<sessionId>` al desplegar. Los campos
   persistidos de `PendingComment` (`id`, `kind`, `file` o `messageId`/`turnNumber`, `startLine`,
   `endLine`, `lineText`, `text`, `createdAt`) no cambian, y `serializeComments` produce el
   mismo formato de prompt que hoy.
5. **Seguridad de rutas y File References**: `isSafeRelativePath`, rechazo de rutas `unsafe` en
   `resolveNoteLink` y comportamiento de enlaces externos (`target="_blank" rel="noreferrer"`)
   se conservan. La autorización de las lecturas de archivos sigue en las rutas del Bridge existentes.

---

## Criterios de aceptación (verificables)

1. **URL pura y navegación nativa**: abrir una carpeta, entrar en un archivo, cambiar de scope y
   volver atrás internamente actualiza la barra de direcciones en cada paso. El botón **Atrás**
   del navegador recorre esos pasos en orden inverso y **Adelante** los rehace, mostrando en
   pantalla exactamente la ubicación de la URL. Copiar esa URL y abrirla recargando reproduce la
   misma vista desde el primer render SSR.
2. **Sin doble fuente de navegación**: en `packages/chatbot` no existen referencias a
   `FileBrowserProvider`, `createFileBrowserStore`, `useFileBrowser`, `useFileBrowserIds`,
   `applyLocation` ni `DeepLinkSync`, ni `eslint-disable` de `exhaustive-deps` para `initialLocation`.
   Los `Note Link` y los `file:`/Artifact links funcionan con `<Link>` estándar (sin `onClick`
   que haga `preventDefault` + mutación manual del store).
3. **Comentarios independientes de la URL**: con comentarios pendientes en varios archivos y en
   una respuesta del agente, navegar entre archivos, carpetas y scopes, pulsar Atrás/Adelante o
   seguir un `Note Link` conserva todos los comentarios sin parpadeo a lista vacía, sin tener
   que recargar desde `localStorage` en cada paso. Enviar un mensaje desde el chat adjunta y
   limpia los comentarios exactamente igual que antes.
4. **Message Edit coherente**: en una transcripción con múltiples ReAct Cycles, reasoning y
   mensajes assistant sin texto tras el mensaje editado, el número mostrado en
   `edit-message-banner` y los bloques marcados `data-abandoned="true"` provienen de la misma
   proyección y son consistentes según la regla de `discardedMessageCount`.
5. **Memoización restaurada**: un test de componente que teclea varias veces en el composer de
   `AgentCodeChat` con un transcript ya cargado demuestra que `AgentMessage` no re-renderiza
   los mensajes cuyas props no han cambiado (p. ej. contador/spy de render en el módulo hijo o
   verificación de referencias estables de props memoizadas).
6. **Un único Markdown comentable sin parches de DOM**: no queda ningún `MutationObserver` para
   anclar líneas de código en la conversación ni `marked.lexer` duplicando segmentación de
   bloques comentables; tanto la preview `.md` del File Browser como las respuestas del agente
   pasan por `CommentableMarkdown`. Ningún archivo de `lib/` importa desde `components/`.
7. **Vistas de Subagent sin providers ajenos**: `SubagentSessionView` no monta `FileBrowserProvider`
   ni `PendingCommentsProvider`; los enlaces `file:`, Artifact y `SubagentToolLink` siguen usando
   `subSessionId` como `sessionId` de la conversación mostrada.

---

## Estrategia de tests (perfiles de `packages/chatbot/tests/AGENTS.md` y ADR 0013)

1. **Tests puros en node (unit)**:
   - `transcript-projector.test.ts`: absorbe y amplía los casos de `group-items.test.ts`,
     `react-cycles.test.ts` y `response-comments.test.ts` (ciclos, `REASONING_SUFFIX`, anclaje de
     `turnFiles`, elegibilidad de `commentTarget` por Turn, descarte de huérfanos) y tests de
     `selectAbandonedBranch` con transcripciones mixtas.
   - `file-links.test.ts` y `file-browser-deep-link.test.ts` (actualizados): builders canónicos
     (`scope`, `dir`, `file`), round-trip `href → searchParams → parse → location`, rechazo de
     traversal/absolutas, `breadcrumbsForLocation` derivado de `dir` efectivo, conservación de
     `resolveNoteLink` (incluidos casos `unsafe` y `other`).
   - `pending-comments-store.test.ts` (nuevo, con `storage` fake en memoria): creación con
     borradores preexistentes (primer snapshot ya poblado), `upsert` por `id` y por `sameAnchor`
     (incluido el caso de edición de un comentario heredado `start=end` como rango `start..end`
     preservando `id` sin duplicar), `remove`, `clear`, índices precalculados con referencias
     estables entre suscripciones si no cambia ese índice, tolerancia a JSON corrupto y persistencia
     en cada mutación.
   - `markdown-comment-blocks.test.ts` (nuevo): offsets de línea de `parseMarkdownIntoBlocks` en
     bloques separados por líneas en blanco, headings ATX/Setext, listas, tablas, fences cerrados
     y sin cerrar (equivale a los casos hoy repartidos entre `markdown-preview` y `responseBlocks`).
2. **Tests de componente (unit con RTL/jsdom, providers reales en el seam)**:
   - `CommentableMarkdown` (fusiona/renombra `markdown-preview-comments.test.tsx` y los casos
     comentables de `agent-response-comments.test.tsx`): marcadores por rol/etiqueta accesible
     (`Comment on...`, botones de marcador), selección de línea en código y de rango en bloque,
     cabecera ligera con lenguaje y botón de copiar en bloques de código, `showCodeLineNumbers`
     (`true` vs `false`), actualización de resaltado Shiki y marcas a través del `memo` de
     `<Response>`, ausencia de duplicados al re-renderizar, y compatibilidad con un comentario
     previo de rango `start=end` desde `CodeViewFrame` y `AgentResponse`.
   - `agent-conversation` + `message-edit-chat` + `agent-message`: banner vs `data-abandoned` y
     no re-render de mensajes memoizados al escribir en el composer. Eliminar los mocks de
     `file-browser-provider` en las suites `agent-code-chat-*` (~12 ficheros que hoy envuelven o
     mockean `FileBrowserProvider`) usando `PendingCommentsProvider` real y limpiando `localStorage`
     en `beforeEach`.
   - `subagent-session-view.test.tsx`: renderiza sin `FileBrowserProvider` ni
     `PendingCommentsProvider`, no activa respuestas comentables (`enableResponseComments: false`)
     y mantiene `SubagentToolLink`, `TurnFilesChanged` y enlaces `file:` apuntando a `subSessionId`.
   - `CodeViewFrame` (`code-view-frame.test.tsx`): el toggle Raw/Preview sigue funcionando y
     renderiza la preview Markdown con `CommentableMarkdown`.
3. **E2E en Test Environment (Playwright, `tests/e2e/agent-code/`)**:
   - Nueva spec `file-browser-navigation.spec.ts`: navegación real por carpeta y archivo con
     verificación de `page.url()`, botones Atrás/Adelante del navegador de Playwright, recarga
     de un deep link y conservación de un comentario pendiente tras esas navegaciones (verificando
     el marcador/comentario al volver al archivo o en la barra de comentarios al volver al chat).
   - `message-edit-rejected.spec.ts`, `reconnect.spec.ts` y `worker-restart.spec.ts` deben pasar
     sin cambios.
4. **Verificación de paquete**: `pnpm --filter chatbot test:unit` y `pnpm verify:fast` como
   verificación habitual del esfuerzo, y `pnpm verify:full` (incluyendo la nueva E2E de
   navegación del File Browser) antes de mergear.

---

## Fuera de alcance (Out of scope)

- Cualquier cambio en `packages/coding-agent` (Worker), `BranchTranscriptProjector` del servidor,
  protocolo AG-UI, contratos `/connect` o `/snapshot`, o rutas BFF (la lectura de archivos
  `fetchDir`/`fetchChanges` y los endpoints de cambios ya existen y no cambian).
- Semántica de Message Edit, rewind del Worker, Pending Message, Steering, cancelación o
  persistencia de `turnFiles` (ADR 0007, 0015, 0019, 0020).
- Persistir comentarios pendientes en la base de datos o en el servidor: siguen siendo borradores
  locales del navegador en `localStorage` (solo cambia su módulo dueño y que se cargan sin parpadeo).
- Soporte de comentarios de solo lectura o Response Comments interactivas dentro de la vista de
  Subagent (sigue siendo de solo lectura sin comentarios).
- Cambios de diseño visual o de estilo CSS del File Browser, banners o tarjetas (solo se unifican
  las reglas de anclaje de comentarios y la coherencia del contador de Message Edit).
- Migración de URLs antiguas con deep links: `?scope=tree&file=ruta` y `?scope=uncommitted&file=ruta`
  ya existentes **siguen funcionando** (parsean a la misma ubicación sin necesidad de `dir` explícito).

---

## Deploy

Solo toca `packages/chatbot` (y documentación raíz/ADR). Sin migraciones de base de datos ni
cambios en el Worker. En producción requiere `pnpm preview` con rebuild (ventana de parada de
~1–2 min, previa aprobación explícita del operador para `pm2 restart`/`preview`). Los comentarios
pendientes de los usuarios en `localStorage` sobreviven al despliegue porque clave y formato
persistido no cambian.
