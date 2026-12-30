# Spec: Comment Threads en Coding Agent

**Status:** ready-for-agent

**ADR:** [0022](../../docs/adr/0022-comment-threads-live-in-the-session-tree.md)

**Prototipo:** [prototype.html](./prototype.html) (con agente simulado, fiel a esta especificación).

Términos de `CONTEXT.md`: **Comment Thread**, **Response Comment**, **Coding Agent Session**,
**Coding Agent Worker**, **Coding Agent Bridge**, **Coding Agent UI**, **Turn**, **ReAct Cycle**,
**Message Edit**, **Abandoned Branch**, **Pending Message**, **Steering**, **File Browser**,
**Compaction**, **Subagent**, **Repository**.

## Problem Statement

El usuario puede anotar líneas de un archivo o bloques de una respuesta del agente, pero al enviar
los comentarios se aplanan como texto dentro del prompt y desaparecen de su sitio. El agente
contesta a todos juntos en una sola respuesta del chat: el usuario tiene que deducir qué parte
responde a qué comentario y no puede continuar la discusión sobre uno concreto.

## Solution

Cada comentario enviado desde el composer abre un **Comment Thread** persistente proyectado desde
la rama activa del JSONL de la sesión. Durante un **Turn** normal, el agente responde dentro de
cada hilo mediante una herramienta dedicada (`reply_to_comment`) y las respuestas aparecen en
directo en las tarjetas del chat y en el **File Browser**. El usuario puede replicar, resolver o
reabrir cualquier hilo, mientras la respuesta principal del chat queda reservada para el prompt
general y un resumen breve.

## User Stories

### Comentar y enviar

1. Como usuario, quiero comentar una línea o un rango de un archivo en el File Browser, para señalar exactamente a qué código me refiero.
2. Como usuario, quiero comentar un bloque o línea de la respuesta final de un Turn completado (`Response Comment`), para discutir esa parte concreta.
3. Como usuario, quiero acumular comentarios nuevos y réplicas a hilos existentes y enviarlos juntos desde el composer del chat, para hacer una revisión completa de una sola vez.
4. Como usuario, quiero enviar comentarios sin escribir texto en el prompt, para no rellenar texto innecesario.
5. Como usuario, quiero editar o borrar un comentario pendiente antes de enviarlo, para corregirlo.
6. Como usuario, quiero que mis pendientes sobrevivan a recargas y a la navegación entre el chat y el File Browser, para no perder borradores.
7. Como usuario, quiero ver en el File Browser cuántos comentarios pendientes tengo y un botón `"Open chat"`, para volver al composer a enviarlos.
8. Como usuario, quiero poder seguir anotando comentarios pendientes mientras hay un Turn en marcha, para enviarlos en el siguiente Turn sin perderlos.
9. Como usuario, quiero que si el servidor rechaza un envío antes de abrir el Turn, mis comentarios vuelvan a pendientes sin perderse.

### Leer y responder

10. Como usuario, quiero que cada comentario reciba respuesta dentro de su propio hilo, para no buscarla mezclada en el chat.
11. Como usuario, quiero ver cada respuesta en cuanto el agente termine de generarla, para empezar a leer sin esperar al cierre del Turn.
12. Como usuario, quiero ver `"Replying…"` únicamente en los hilos pendientes de respuesta del Turn en marcha, para distinguirlos de hilos antiguos sin contestar.
13. Como usuario, quiero que las respuestas admitan Markdown y bloques de código, para que sean legibles y útiles.
14. Como usuario, quiero replicar en un hilo existente, para continuar la discusión conservando su contexto.
15. Como usuario, quiero ver bajo mi mensaje una tarjeta por comentario con el intercambio de ese Turn, para leerlo todo sin abrir archivos.
16. Como usuario, quiero las tarjetas de comentarios plegadas por defecto con resumen de una línea y badge de estado (expandibles al pulsar), para no saturar el chat.
17. Como usuario, quiero que un mensaje enviado solo con comentarios muestre una cabecera compacta (sin burbuja de texto vacía) desde la que pueda editar o navegar el mensaje.
18. Como usuario, quiero navegar desde una tarjeta a su archivo (y línea) o a la respuesta de origen, para revisar el contexto completo.
19. Como usuario, quiero ver marcadas en el File Browser las líneas con hilo abierto y abrir el hilo en un panel flotante, para que el código no salte.
20. Como usuario en móvil, quiero que el hilo en archivos se abra como panel inferior, para leer y escribir cómodamente.
21. Como usuario, quiero ver marcados los bloques con hilo en las respuestas del agente y abrir el hilo en un panel flotante al pulsar la marca (panel inferior en móvil), para que la respuesta no cambie de altura.
22. Como usuario, quiero ver el contador de hilos abiertos más comentarios pendientes nuevos por archivo en las listas del File Browser, para localizar rápido dónde hay conversación.
23. Como usuario, quiero que la respuesta general del chat no repita el contenido ya escrito en los hilos y cierre con un resumen breve.
24. Como usuario, quiero operar los hilos con teclado y lector de pantalla, para no depender del ratón.

### Ciclo de vida

25. Como usuario, quiero resolver un hilo cuando el tema quede cerrado, y poder reabrirlo manualmente o replicando en él.
26. Como usuario, quiero que solo yo pueda resolver o reabrir un hilo, para decidir cuándo está cerrado.
27. Como usuario, quiero que un hilo en un archivo siga a su código cuando cambia de línea o de indentación, tanto en la vista de archivo completo como en la de diff.
28. Como usuario, quiero que un hilo cuya línea queda fuera de los hunks visibles de un diff siga accesible encima del diff con su número de línea, sin marcarse `"Outdated"`.
29. Como usuario, quiero que un hilo cuyo código ya no existe pase a `"Outdated"` y siga accesible encima del archivo, para no perder la conversación.
30. Como usuario, quiero que un hilo que no recibió respuesta al terminar el Turn se marque `"No reply"`, permitiéndome replicar para insistir.
31. Como usuario, quiero que mis hilos sobrevivan a recargas y se vean desde otro dispositivo, para continuar donde lo dejé.
32. Como usuario, quiero que un Message Edit descarte automáticamente todo lo escrito en la Abandoned Branch (hilos nuevos, réplicas y resoluciones posteriores), sin alterar mis pendientes locales.
33. Como usuario, quiero que el agente recuerde el contexto de un hilo antiguo tras una Compaction, para no tener que repetirme.

## Implementation Decisions

### D1. Modelo de hilo y estados derivados

Un **Comment Thread** no se almacena como entidad mutable aparte: se **proyecta** en una pasada desde la rama activa del JSONL. Forma del contrato compartido (`coding-agent/protocol`):

```ts
type CommentAnchor =
  | { kind: "file"; path: string; startLine: number; endLine: number; excerpt: string }
  | { kind: "response"; messageId: string; startLine: number; endLine: number; excerpt: string };

interface CommentThreadMessage {
  id: string;            // único y estable (para keys React e idempotencia en replay)
  author: "user" | "agent";
  text: string;
  userMessageId: string; // PK del mensaje user que abrió el Turn de este intercambio
  timestamp: number;
}

interface CommentThread {
  id: string;            // generado exclusivamente por el Coding Agent Worker (ADR 0019)
  anchor: CommentAnchor; // inmutable; nunca se reescribe
  resolved: boolean;
  messages: CommentThreadMessage[];
}
```

- `excerpt` guarda el texto completo del rango sin recorte a 60 caracteres para permitir la reubicación, sujeto a un techo defensivo de 4.000 caracteres / 120 líneas.
- `userMessageId` es siempre el `messageId` del mensaje `user` inicial del Turn que disparó el intercambio. Une la tarjeta del chat con la respuesta del agente aunque durante el Turn se inyecten `Pending Message` o `Steering`.
- **Derivación de estado sin falsos positivos entre Turns:**
  - El Worker expone `activeTurnThreadIds: string[]` (hilos incluidos en el Turn actualmente en ejecución).
  - Un hilo muestra **`"Replying…"`** solo si `isRunning === true`, su `id` pertenece a `activeTurnThreadIds` y todavía no tiene un mensaje `author: "agent"` con el `userMessageId` del Turn activo.
  - Un hilo muestra **`"No reply"`** si `resolved === false`, no está `"Replying…"` y su último mensaje tiene `author === "user"`.
  - Un hilo resuelto nunca muestra `"Replying…"` ni `"No reply"`.

### D2. Envío, validación y rollback

- El texto del prompt viaja en el mensaje de usuario habitual; los comentarios pendientes viajan estructurados en `forwardedProps.comments` (junto a `branchFromMessageId`), y el Coding Agent Bridge los valida y reenvía al Worker en `sendPrompt`:

  ```ts
  type OutgoingComment =
    | { threadId: string; text: string }
    | { anchor: CommentAnchor; text: string };
  ```

- **Validación en el borde Bridge y en el Worker (antes de abrir el Turn y antes de rebobinar en Message Edit):**
  - Máximo 25 comentarios por envío; `text` obligatorio no vacío (máx. 8.000 caracteres); `excerpt` máx. 4.000 caracteres; `1 <= startLine <= endLine`.
  - Para `kind: "file"`, `anchor.path` debe pasar `isSafeRelativePath` (ruta POSIX relativa sin traversal).
  - Cada `threadId` debe existir en la rama activa (o en el prefijo que sobrevivirá a un Message Edit). Si no existe → `404` (`SessionNotFoundError` / error tipado equivalente en `rpcErrorHttpStatus`).
  - No se admiten dos comentarios para el mismo `threadId` en un mismo envío → `400` (`InvalidParamsError`).
  - Para `kind: "response"` nuevo, `anchor.messageId` debe corresponder a un mensaje `assistant` de la rama activa (o del prefijo superviviente en Message Edit) → `400`.
  - **Un solo hilo abierto por ancla/rango:** se rechaza (`409 Conflict`) crear un hilo nuevo cuyo rango coincida o se solape con un hilo abierto en el mismo archivo/mensaje, así como enviar dos comentarios nuevos con rangos solapados en la misma petición.
  - Cualquier rechazo deja la sesión intacta (nunca rebobina ni escribe en JSONL).

- **Envío sin texto de prompt:** es válido siempre que `comments.length > 0`. Cuando es el primer Turn de una sesión nueva, la etiqueta de la sesión usa `labelFromFirstPrompt(comments[0].text)` tanto en el Bridge (`updateSessionLabel`) como en el cliente (`AgentCodeChat`, derivándola del primer hilo del primer Turn cuando el texto del mensaje es vacío).
- **Rollback seguro en el cliente:** `CodingAgentSessionStore.sendMessage` distingue explícitamente un fallo **previo a `RUN_STARTED`** (rechazo HTTP `400`/`404`/`409` o fallo de conexión inicial) de un error o desconexión **posterior a `RUN_STARTED`**.
  - Si falla antes de `RUN_STARTED`: elimina el mensaje optimista `optimistic-…` (tanto en envíos normales como en Message Edit) y reincorpora los comentarios de ese envío a `PendingCommentsStore` haciendo merge con los nuevos pendientes que el usuario pudiera haber creado mientras tanto.
  - Si el stream se corta o falla después de `RUN_STARTED`: el Worker ya aceptó los comentarios; no se devuelven a pendientes.
- **Borradores locales (`PendingCommentsStore`):** siguen en `localStorage` por sesión ([ADR 0021](../../docs/adr/0021-coding-agent-transcript-projection-url-file-browser-and-commentable-markdown.md)) y añaden `threadId?: string` para distinguir réplicas pendientes de comentarios nuevos. Los borradores guardados con el formato anterior siguen siendo válidos. Durante un Turn en marcha el usuario puede crear, editar o borrar pendientes para el siguiente Turn; la cola mid-Turn (`Pending Message` / `Steering`) sigue admitiendo solo texto plano.

### D3. Lo que lee el modelo y escapado

El Worker compone los bloques de comentarios después de expandir `/skill:` e inlinear adjuntos en `PromptAssembler`, y los añade al texto enviado a Pi:

```xml
<comment thread="t_81f" kind="file" file="src/a.ts" lines="87-90">
<excerpt>…</excerpt>
<previous>
[user] …
[agent] …
</previous>
<text>¿Por qué dos estados?</text>
</comment>
```

Para un comentario sobre respuesta del agente:

```xml
<comment thread="t_92c" kind="response" message="msg_abc" lines="7">
<excerpt>…</excerpt>
<text>¿Y si es una sola línea de 5.000 caracteres?</text>
</comment>
```

- **`<previous>` acotado:** se incluye siempre en las réplicas para que el hilo sobreviva a una **Compaction**, limitado a los últimos 6 mensajes del hilo y un techo de 4.000 caracteres (conservando siempre el mensaje inicial que abrió el hilo y el sufijo más reciente con un marcador `[... N earlier messages omitted ...]` si excede el presupuesto).
- **Escapado seguro sin corromper código:**
  - En lugar de convertir todo `<`/`>` a `&lt;`/`&gt;` (que degrada fragmentos TypeScript/JSX), los bloques utilizan un delimitador de sección/cierre protegido (p. ej. escapando únicamente etiquetas reservadas del envoltorio `</comment>`, `</excerpt>`, `</previous>`, `</text>` y cualquier secuencia `<<<ATTACHED_FILE` / `<<<END_ATTACHED_FILE>>>` en su interior).
  - En `BranchTranscriptProjector`, `splitAttachedFiles` nunca analiza el contenido de comentarios, y el texto visible del mensaje de usuario sigue viniendo de `clientPromptText`.
- Los comentarios ya normalizados (con su `threadId` definitivo y `id` de mensaje generados por el Worker) se persisten en el propio `user` message como `commentInputs`, al lado de `messageId` y `clientPromptText`.

### D4. Cómo responde el agente (`reply_to_comment`)

- Nueva extensión first-party in-process en `packages/coding-agent/src/extensions/comment-threads/` registrada en `createExtensionFactories()` (`src/workspace/extension-factories.ts`) y excluida en **Subagents** mediante `selectExtensionFactories()`.
- Registra la herramienta `reply_to_comment({ threadId: string, text: string })`.
- El estado de hilos pendientes del Turn activo (`ActiveTurnComments`, con `userMessageId`, `pendingByThreadId` y `anchorLabelByThreadId`) se asocia 1:1 al `SessionManager` mediante un `WeakMap` privado —mismo patrón que `SessionMessageIdentity` en [ADR 0019](../../docs/adr/0019-coding-agent-message-identity-and-session-turn-files.md), cero estado global— y se limpia en `TurnCollector.stop()`.
- Reglas de ejecución de `reply_to_comment`:
  - Rechaza con `isError: true` y mensaje legible si no hay Turn con comentarios, si `threadId` no pertenece al Turn activo, si ya fue contestado en este Turn, o si `text` está vacío. El agente puede corregirse sin abortar el Turn.
  - Si es válida, marca el hilo como contestado en `ActiveTurnComments` y devuelve un resultado exitoso guardando en **`details`**:
    `{ threadId, text, userMessageId, anchorLabel, messageId, timestamp }`.
- Las instrucciones del prompt (inyectadas en `before_agent_start` solo cuando el Turn lleva comentarios) indican al agente: contestar cada comentario en su hilo con `reply_to_comment`, aplicar antes el cambio de código si el comentario lo pide, no repetir el contenido en el chat y cerrar con un resumen breve.
- La respuesta se considera entregada cuando el `toolResult` es exitoso (`!isError`); no se hace streaming letra a letra dentro de la tarjeta.
- En el **ReAct Cycle** aparece como un paso más (`"Reply · <anchorLabel>"`, ej. `"Reply · tool-call-detail.tsx:87"` o `"Reply · Response 1 · L7"`), tomando `anchorLabel` del propio resultado/hilo.
- Si el Turn termina (con éxito, error o cancelación) sin que el agente haya contestado algún hilo, no hay reintento automático: el hilo pasa a estado `"No reply"`.

### D5. Persistencia, proyección y eventos en directo

- **Fuente única:** la rama activa del JSONL (`sessionManager.getBranch()`), leída en una sola pasada por `BranchTranscriptProjector`:
  - Mensajes de usuario: desde `entry.message.commentInputs` en cada entrada `message` con `role === "user"`.
  - Respuestas del agente: **exclusivamente** desde entradas `message` con `role === "toolResult"`, `toolName === "reply_to_comment"` e `isError !== true`, leyendo `details` (`threadId`, `text`, `userMessageId`, `messageId`, `timestamp`). Esto garantiza que llamadas rechazadas o abortadas nunca aparezcan como respuestas y que mensajes `Steering` / `Pending Message` inyectados mid-Turn nunca desplacen el `userMessageId`.
  - Resoluciones y reaperturas: desde entradas `custom("comment_thread_resolved", { threadId, resolved: boolean })`. Una réplica del usuario posterior a una resolución vuelve a poner `resolved = false`.
- **`SessionSnapshot`** añade dos campos opcionales (tolerantes a Workers antiguos):
  - `commentThreads?: CommentThread[]`
  - `activeTurnThreadIds?: string[]`
- **Sincronización en vivo (1 solo `CUSTOM` + eventos estándar de tool):**
  - **Inicio del Turn (único evento `CUSTOM` nuevo en `KnownAguiEvent`, `src/agui/agui-event.ts`):**
    `coding_agent_comment_threads_turn_started`: `{ userMessageId: string, threads: CommentThread[], activeTurnThreadIds: string[] }` — emitido en `message_end` del mensaje `user` inicial (cuando Pi ya lo persistió en `sessionManager` y `isSyncPoint` actualiza `snapshotCursorSeq`, evitando perder hilos en reconexiones durante el primer Turn). Pasa por `SessionEventLog` y su aplicación en `agent-event-reducer.ts` es **idempotente** (merge por `thread.id` y deduplicación por `message.id`).
  - **Respuestas del agente en directo (sin `CUSTOM` adicional):** viajan a través de los eventos estándar de AG-UI de la herramienta `reply_to_comment` (`TOOL_CALL_*` + `TOOL_CALL_RESULT` + `STEP_FINISHED`), cuya reconexión ya garantizan `SessionEventLog` y `reconnect-prelude.ts`. Durante el Turn activo, el cliente proyecta cada llamada `reply_to_comment` con `status === "ok"` (`!toolErrors.has(toolCallId)`) sobre el hilo correspondiente en `commentThreads`, heredando el `userMessageId` del último mensaje `author: "user"` de ese `threadId` (inmune a `Steering` mid-Turn). Si `STEP_FINISHED` llega con `isError: true`, el re-render descarta la respuesta rechazada.
  - Al cerrarse el Turn (`RUN_FINISHED` o `RUN_ERROR`), el store limpia `activeTurnThreadIds = []`, haciendo que cualquier hilo no contestado pase automáticamente de `"Replying…"` a `"No reply"`. Al recargar o entrar en `/files`, la única autoridad persistida sigue siendo `SessionSnapshot.commentThreads` proyectado por el Worker desde el JSONL.

### D6. Resolver y reabrir

- Nueva RPC en el Worker: `setCommentThreadResolved({ sessionId, project, threadId, resolved: boolean })` y ruta en el Bridge: `POST /api/agent/code/sessions/[sessionId]/comment-threads/[threadId]/resolve` (protegida con `authorizeCodingAgentSession`).
- El Worker carga la sesión mediante `resolveSessionEntry(sessionId, project)` para soportar sesiones **cold** que no estén en memoria.
- Errores tipados (alineados con `rpcErrorHttpStatus` y `WORKER_SCENARIOS`):
  - `404` si la sesión o `threadId` no existen en la rama activa.
  - `409 Conflict` si hay un Turn en ejecución (`isStreaming || activeRun`), evitando escribir en la rama mientras Pi trabaja (misma disciplina que `turn_files`).
- Persiste `sessionManager.appendCustomEntry("comment_thread_resolved", { threadId, resolved })` y devuelve `{ threadId, resolved }`. No abre un Turn ni notifica al agente.
- En el chat, los botones `"Resolve"` y `"Reopen"` aparecen desactivados mientras `isRunning`.
- En `/files` (sin conexión SSE a la sesión), un `409` muestra un aviso visible sin mutar el estado local. Si tiene éxito, actualiza el estado local de `/files` y marca el estado de la sesión para que al volver al chat el store sincronice el snapshot actualizado (sin depender de caché de ruta).

### D7. Reubicación en archivos y unicidad de ancla

Función pura en el cliente (`relocateCommentAnchor(anchor, fullFileContent | null)`), que devuelve `{ status: "anchored", startLine, endLine, movedFrom?: number }` o `{ status: "outdated" }`:

1. Normaliza saltos de línea (`\r\n` → `\n`) tanto en `excerpt` como en el archivo.
2. **Posición original:** si las líneas `[startLine..endLine]` coinciden exactamente con `excerpt`, se mantiene (`movedFrom: undefined`).
3. **Desplazamiento exacto:** busca coincidencia exacta de líneas completas; con varias, gana la más cercana a `startLine`. *Guarda para líneas triviales:* si el fragmento es una única línea con `<= 3` caracteres tras `trim()` (p. ej. `}`, `{`, `);` o línea vacía), no se reubica a otra posición para evitar falsos positivos y pasa a `"Outdated"`.
4. **Tolerancia a indentación:** si el paso 3 falla y el fragmento no es trivial, busca coincidencia exacta línea a línea tras `trim()`, ganando la más cercana a `startLine`. Así un refactor que indenta un bloque dentro de un `if` o `try/catch` mantiene el hilo anclado.
5. Si no hay coincidencia, o el archivo no existe / fue borrado, devuelve `"Outdated"`.

- **Vista de diff (`DiffCodeView`):** cuando el archivo tiene hilos, carga también el archivo completo (`fetchFile`) para ejecutar la reubicación.
  - Si el archivo está borrado, es binario o supera 1 MB (`tooLarge`), sus hilos abiertos se listan como `"Outdated"` en la cabecera del archivo.
  - Si un hilo queda anclado en líneas fuera de los hunks visibles del diff (o cruza parcialmente el borde de un hunk), se lista en la cabecera del archivo con su número de línea (`L14`, etiqueta `"Outside diff"`) y acceso directo a la vista de archivo completo, sin marcarlo `"Outdated"`.
- **Unicidad por línea/rango:** existe como máximo un hilo abierto por línea/rango sin solapamiento. Comentar sobre cualquier línea cubierta por un hilo abierto abre ese hilo para replicar. Si el hilo anterior está resuelto, se puede abrir uno nuevo.

### D8. Interfaz

- **Chat (tarjetas bajo el mensaje):**
  - Bajo cada mensaje enviado con comentarios se muestra un panel con una tarjeta por comentario y el intercambio de ese Turn.
  - **Todas las tarjetas se muestran plegadas por defecto** (incluidas las del último mensaje con comentarios y tras recargar), con resumen de una línea y badge de estado (`Replying…`, `No reply`, `Resolved`), y se expanden al pulsarlas. No hay estado especial de "mensaje en curso abierto". Las tarjetas abiertas por el usuario se pliegan de nuevo al pulsar su cabecera.
  - Solo la última tarjeta de cada hilo permite escribir una réplica (`"Reply…"` → `"Add to message"`) y pulsar `"Resolve"` / `"Reopen"` (visible al expandirla). Las tarjetas anteriores de ese mismo hilo indican `"Continues in a later message"` con botón `"Show"` para abrir y saltar a la última.
  - **Envío sin texto de prompt:** en lugar de omitir `UserMessage`, se renderiza una cabecera compacta (ej. `"2 comments"`) dentro de `data-role="user"`, manteniendo disponibles el botón de Message Edit y la navegación Prev/Next, seguida de las tarjetas.
  - Cada tarjeta incluye `"Open file"` o `"Show in response"` para ir al origen.
- **Respuestas del agente (`Response Comments`):**
  - El bloque con hilo abierto mantiene su marca; al pulsarla (o al pulsar `"Show in response"` en una tarjeta) se abre el hilo en un **panel flotante** anclado al bloque/marca (`role="dialog"`, panel inferior en móvil `<= 820px`, `Escape` cierra y devuelve el foco al ancla), de modo que la respuesta no cambia de altura. Se abre como máximo un panel flotante de hilo a la vez.
  - Las **tarjetas bajo el mensaje de usuario** (`D8` primera sección) sí se muestran **en línea** en el flujo del chat.
- **File Browser (`/files`):**
  - Los hilos llegan en el render del servidor; si el Worker no responde, la página funciona sin hilos.
  - Las líneas con hilo abierto se marcan en el margen; al pulsar la línea o marca se abre un **panel flotante** anclado a la línea (en móvil `<= 820px`, panel inferior) para que el código no se desplace.
  - Los hilos `"Outdated"`, resueltos y (en diff) `"Outside diff"` se listan plegables encima del archivo.
  - **Barra inferior de archivos:** aparece solo cuando hay pendientes (comentarios nuevos o réplicas), mostrando el contador y **`"Open chat"`**. Todo envío se realiza desde el composer del chat.
  - **Contador por archivo en listas:** hilos abiertos más comentarios pendientes nuevos (sin duplicar réplicas a hilos abiertos ya contados).
- **Accesibilidad y teclado:** `Enter`/`Espacio` sobre una línea/bloque abre el hilo o compositor; `Cmd/Ctrl+Enter` guarda en pendientes (`"Add to message"`); `Escape` cierra el panel y devuelve el foco al ancla; el panel flotante usa `role="dialog"` y `"Replying…"` usa `role="status"`.
- **Subagents:** solo lectura, sin hilos ni acciones de comentario.

### D9. Message Edit

- Editar un mensaje carga en el composer únicamente el texto del prompt y los skills (igual que hoy) y **no modifica `PendingCommentsStore`**.
- Si el mensaje editado contenía comentarios, el banner de edición advierte que los comentarios de ese mensaje no se restauran y se descartarán al enviar.
- Al cancelar la edición, el composer vuelve a su borrador previo sin haber alterado los comentarios pendientes.
- Al enviar, el Worker valida los comentarios pendientes que acompañen al nuevo envío contra la rama que quedará **antes** de ejecutar `navigateTree`. Tras rebobinar, `BranchTranscriptProjector` descarta automáticamente cualquier hilo, réplica o resolución de la `Abandoned Branch`.

## Testing Decisions

Se prueba el comportamiento visible en los puntos de entrada reales, no detalles privados de implementación (ADR 0013). Todas son pruebas unitarias salvo el último punto:

1. **Worker, por su transporte HTTP** con workspace aislado y Model Gateway simulado:
   - Envío con comentarios nuevos (archivo y respuesta) y réplicas, respuestas vía `reply_to_comment`, `details` proyectados y paso en ReAct Cycle.
   - Rechazos tipados (`400`/`404`/`409`): `threadId` inexistente, duplicado en mismo envío, doble respuesta de herramienta, ancla `response` inexistente, rango solapado con hilo abierto, path traversal en `anchor.path`, límites excedidos.
   - `Steering` / `Pending Message` mid-Turn: la respuesta `reply_to_comment` conserva el `userMessageId` inicial del Turn.
   - Llamada rechazada o abortada a `reply_to_comment` no se proyecta como respuesta al recargar.
   - Cancelación y Turn sin respuesta (hilo queda sin respuesta, sin reintento automático).
   - `setCommentThreadResolved` (`resolved: true` y `false`), carga cold desde disco y rechazo `409` durante un Turn.
   - Message Edit: validación contra rama futura antes de rebobinar y descarte automático de la `Abandoned Branch`.
   - Recarga desde disco, texto/excerpt con sintaxis reservada (`</comment>`, `/skill:`, `<<<ATTACHED_FILE`), truncado de `<previous>` y Subagent sin la herramienta.
   - Extensión de `WORKER_SCENARIOS` y `rpc-conformance.test.ts` con `setCommentThreadResolved` y `commentThreads`.
2. **Store de sesión y proyección cliente del chatbot** (`coding-agent-session-store`, `agent-event-reducer`, `transcript-projector`):
   - Hidratación desde `SessionSnapshot.commentThreads` y `activeTurnThreadIds`.
   - Evento `coding_agent_comment_threads_turn_started` e idempotencia en reconexión/replay.
   - Proyección en vivo de respuestas desde eventos estándar de `reply_to_comment` (`status === "ok"`), descarte cuando `isError: true`, y herencia correcta de `userMessageId` con `Steering` mid-Turn.
   - Derivación de `"Replying…"` vs `"No reply"` entre Turns consecutivos (un hilo antiguo `"No reply"` nunca pasa a `"Replying…"` durante un Turn posterior).
   - Rollback de pendientes y mensaje optimista ante rechazo previo a `RUN_STARTED` (vs conservación tras corte de red posterior a `RUN_STARTED`).
3. **Componentes** (`agent-code-chat-*`, `code-view-frame`, `diff-code-view`, `comment-composer`):
   - Tarjetas inline **plegadas por defecto** (resumen + badge visible cerradas, expansión al pulsar, enlace `"Continues in a later message"`), cabecera compacta en envíos sin prompt con Edit operativo, panel flotante / panel inferior móvil en archivos y en respuestas del agente, barra de archivos con `"Open chat"`, `Resolve`/`Reopen` desactivados en Turn y aviso ante `409` en `/files`, Message Edit con aviso y sin tocar `PendingCommentsStore`.
4. **Reubicación** (tabla de casos sobre función pura): posición igual, desplazado exacto, múltiple coincidencia (más cercana), línea trivial (`}`) → `"Outdated"`, cambio de indentación, `\r\n` vs `\n`, archivo borrado/binario/`>1MB`, línea fuera de hunks del diff (`Outside diff`).
5. **Un recorrido E2E** (`file-browser-navigation`): comentar en un archivo → pulsar `"Open chat"` → enviar desde el composer → ver respuesta llegar en vivo en la tarjeta → recargar → resolver y reabrir el hilo.

## Out of Scope

- Recordatorio automático al agente cuando deja un hilo sin contestar.
- Envío directo desde el File Browser (`"Send now"` y `"Send all"`).
- Botón `"Resend"` en hilos `"No reply"`.
- Restaurar en el composer los comentarios del mensaje editado durante un Message Edit.
- Múltiples hilos abiertos sobre rangos solapados o compartiendo `startLine`.
- Que el agente abra hilos por su cuenta.
- Hilos ejecutados en paralelo al agente principal o enviados durante un Turn.
- Streaming letra a letra dentro de los hilos, estado leído/no leído y panel global de hilos.
- Editar o borrar mensajes de hilo ya enviados.
- Progreso del agente en la página de archivos.
- Comentar razonamiento, herramientas, líneas eliminadas o Artifacts.
- Migrar comentarios históricos enviados con el formato anterior.

## Further Notes

- Tool Pruning, si se activa, conserva las herramientas no listadas en su política, por lo que los resultados de `reply_to_comment` no se pierden del contexto.
- Orden sugerido de implementación: (1) protocolo, validación, herramienta `reply_to_comment` y proyección en Worker; (2) evento `CUSTOM` de inicio de Turn en `message_end`, proyección cliente en vivo desde eventos de tool y tarjetas + cabecera sin prompt; (3) `setCommentThreadResolved` (Worker + Bridge + UI); (4) File Browser (panel flotante, reubicación, `DiffCodeView`, barra `"Open chat"`); (5) panel flotante en respuestas y Message Edit; (6) E2E.
