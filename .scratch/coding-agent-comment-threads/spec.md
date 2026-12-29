# Spec: Comment Threads, el Coding Agent responde dentro de los comentarios

**Status:** ready-for-agent (diseño acordado con el operador el 2026-12-29)

**Depende de:** la rama `feat/coding-agent-ui-refinement`, que rehace el composer, las vistas de
archivo y los estilos de comentario. Implementar encima de ella, una vez mergeada.

**ADR:** [0022](../../docs/adr/0022-comment-threads-live-in-the-session-tree.md)

**Prototipo:** [prototype.html](./prototype.html), con agente simulado. Si difiere de la spec,
manda la spec. Diferencias conocidas:

- El conmutador "Hilo en línea / Hilo flotante" era para decidir. En archivos queda **flotante**.
- "Send all" y "Send now" desde un archivo se quedan en el archivo; en la spec navegan al chat.
- La barra de archivos muestra el progreso del agente; en la spec solo muestra pendientes.
- "Resolve" está disponible durante un Turn; en la spec no.

Términos de `CONTEXT.md`: **Comment Thread**, **Response Comment**, **Coding Agent Session**,
**Turn**, **Message Edit**, **Abandoned Branch**, **File Browser**, **Subagent**.

## Problem Statement

El usuario puede comentar líneas de un archivo o bloques de una respuesta, pero la conversación
no continúa ahí. Al enviar, los comentarios se convierten en texto dentro del prompt y
desaparecen de su sitio. El agente contesta a todos juntos en el chat, y el usuario tiene que
deducir qué parte responde a cuál y no puede replicar a una sola.

## Solution

Cada comentario enviado abre un **Comment Thread** persistente. El agente responde en el propio
hilo, dentro de un Turn normal, y el usuario puede replicar, resolverlo o reabrirlo. El chat
muestra una tarjeta por comentario debajo del mensaje enviado, y el File Browser muestra los
hilos sobre sus líneas. La respuesta del chat queda para el prompt general y un resumen breve.

## User Stories

### Comentar y enviar

1. Como usuario, quiero comentar una línea o un rango de un archivo, para señalar exactamente a qué me refiero.
2. Como usuario, quiero comentar un bloque de una respuesta final, para discutir esa parte concreta.
3. Como usuario, quiero acumular comentarios y enviarlos con mi siguiente mensaje, para hacer una revisión completa de una vez.
4. Como usuario, quiero enviar un comentario suelto al momento con "Send now", para resolver una duda sin preparar un mensaje.
5. Como usuario, quiero que "Send now" no toque mi borrador ni los demás pendientes, para no perder trabajo a medias.
6. Como usuario, quiero enviar comentarios sin escribir ningún prompt, para no tener que rellenar texto.
7. Como usuario, quiero editar o borrar un comentario pendiente, para corregirlo antes de enviarlo.
8. Como usuario, quiero que mis pendientes sobrevivan a una recarga y a la navegación, para no reescribirlos.
9. Como usuario, quiero ver en el File Browser cuántos comentarios tengo pendientes, para no olvidarlos.
10. Como usuario, quiero que "Send all" y "Send now" desde un archivo los envíen y me lleven al chat, para ver cómo se contestan.
11. Como usuario, quiero ir al chat sin enviar con "Open chat", para añadir texto antes.
12. Como usuario, quiero que un comentario enviado durante un Turn quede pendiente y no se pierda, para mandarlo después.

### Leer y responder

13. Como usuario, quiero que cada comentario reciba respuesta en su hilo, para no buscarla en el chat.
14. Como usuario, quiero ver cada respuesta en cuanto esté lista, para empezar a leer sin esperar al final del Turn.
15. Como usuario, quiero ver "Replying…" en los hilos que esperan, para saber que el agente los tiene.
16. Como usuario, quiero que las respuestas admitan Markdown y código, para que sean útiles.
17. Como usuario, quiero replicar en un hilo, para seguir la conversación con su contexto.
18. Como usuario, quiero ver bajo mi mensaje una tarjeta por comentario con su respuesta, para leerlo todo sin abrir archivos.
19. Como usuario, quiero las tarjetas del último mensaje abiertas y las anteriores plegadas con resumen, para no llenar el chat.
20. Como usuario, quiero ir de una tarjeta a su archivo o respuesta, para ver el contexto.
21. Como usuario, quiero que las líneas con hilo estén marcadas y abrir el hilo como panel flotante, para que el código no se mueva.
22. Como usuario, quiero ver el número de hilos abiertos por archivo, para saber dónde hay conversación.
23. Como usuario, quiero que el chat no repita lo dicho en los hilos, para leer cada cosa una vez.
24. Como usuario en móvil, quiero que el hilo se abra como panel inferior, para leerlo y escribir cómodamente.
25. Como usuario, quiero manejar los hilos con teclado y lector de pantalla, para no depender del ratón.

### Ciclo de vida

26. Como usuario, quiero resolver un hilo, para quitarlo de en medio cuando me convence.
27. Como usuario, quiero que solo yo pueda resolver, para decidir cuándo está cerrado.
28. Como usuario, quiero que replicar en un hilo resuelto lo reabra, para retomarlo sin pasos extra.
29. Como usuario, quiero que el hilo siga a su código cuando cambia de línea, para que apunte al sitio correcto.
30. Como usuario, quiero que un hilo cuyo código ya no existe pase a "Outdated" y siga accesible, para no perder la conversación.
31. Como usuario, quiero que un hilo sin contestar se marque "No reply" y poder reenviarlo, para no tener que copiarlo.
32. Como usuario, quiero que se le recuerde una vez al agente si olvida un hilo, para no perseguirlo yo.
33. Como usuario, quiero que mis hilos sobrevivan a recargas y se vean desde otro dispositivo, para continuar donde estaba.
34. Como usuario, quiero que un Message Edit descarte lo escrito en los Turns abandonados, para no ver hilos que el agente no recuerda.
35. Como usuario, quiero que al editar un mensaje con comentarios vuelvan mi prompt al composer y los comentarios a pendientes, para corregir ambos.
36. Como usuario, quiero que cancelar esa edición lo deje todo como estaba, para no perder mi borrador.
37. Como usuario, quiero que el agente recuerde un hilo antiguo tras una compactación, para no repetirme.

## Implementation Decisions

### D1. El modelo de hilo

Un Comment Thread se **proyecta**; no se guarda como objeto. Forma decidida:

```ts
type CommentAnchor =
  | { kind: "file"; path: string; startLine: number; endLine: number; excerpt: string }
  | { kind: "response"; messageId: string; startLine: number; endLine: number; excerpt: string };

interface CommentThread {
  id: string;
  anchor: CommentAnchor; // el original; nunca se reescribe
  resolved: boolean;
  messages: { author: "user" | "agent"; text: string; userMessageId: string }[];
}
```

- `userMessageId` es el mensaje del usuario que abrió el Turn. Une cada tarjeta con su respuesta.
- `excerpt` es el texto completo del rango, sin el recorte a 60 caracteres actual: hace falta para reubicar.
- `author` se guarda para poder admitir más adelante hilos abiertos por el agente.
- "Replying…" y "No reply" se derivan: el último mensaje es del usuario y hay, o no, un Turn en marcha.
  Un hilo resuelto no muestra "No reply".

### D2. Envío

- El prompt contiene solo el texto del usuario. Los comentarios viajan en `forwardedProps.comments`,
  junto a `branchFromMessageId`, y el Coding Agent Bridge los valida y los pasa al Worker en `sendPrompt`:

  ```ts
  type OutgoingComment = { text: string } & ({ threadId: string } | { anchor: CommentAnchor });
  ```

- Con `threadId` es una réplica; con `anchor`, un hilo nuevo cuyo id genera el Worker (ADR 0019).
- El Worker rechaza la petición completa, antes de abrir el Turn, si un `threadId` no existe en la
  rama activa o si hay dos comentarios para el mismo hilo. En un Message Edit la comprobación se hace
  contra la rama que quedará y **antes** de rebobinar, para que un rechazo no altere la sesión.
- Si el envío es rechazado, los comentarios vuelven a pendientes. Hoy se borran antes de saberlo.
- Un envío sin prompt es válido. La etiqueta de una sesión nueva usa entonces el primer comentario.
- Los borradores siguen en el navegador (ADR 0021) y ganan un `threadId` opcional. Los guardados con
  el formato actual siguen siendo válidos.
- La cola de mensajes durante un Turn sigue admitiendo solo texto.

### D3. Lo que lee el modelo

El Worker añade los comentarios al texto del mensaje, después de expandir skills y adjuntos:

```xml
<comment thread="t_81f" file="src/a.ts" lines="87">
<excerpt>…</excerpt>
<previous>…mensajes anteriores del hilo…</previous>
<text>¿Por qué dos estados?</text>
</comment>
```

- `<previous>` se incluye siempre en las réplicas, para que el hilo sobreviva a una compactación.
- El contenido se escapa. Un comentario o fragmento que contenga `</comment>`, `/skill:` o la sintaxis
  interna de adjuntos no puede alterar el prompt ni aparecer como adjunto al recargar.
- El texto visible del mensaje sigue siendo solo el prompt, mediante el `clientPromptText` existente.
- Los comentarios estructurados se guardan en el propio mensaje de usuario, como se hace hoy con
  `messageId` y `clientPromptText`.

### D4. Cómo responde el agente

- Una extensión propia registra `reply_to_comment({ threadId, text })`. Los Subagents no la reciben.
- Solo acepta hilos que esperan respuesta en el Turn actual. En otro caso devuelve un error legible y
  el agente puede corregirse. Así no puede abrir hilos ni contestar dos veces.
- Sus instrucciones piden: contestar cada comentario en su hilo, hacer antes el cambio si lo pide,
  no repetir el contenido en el chat y cerrar con un resumen breve.
- La respuesta se considera entregada cuando el resultado de la herramienta es correcto. No se muestra
  texto a medio generar.
- En la actividad del Turn aparece como un paso más ("Reply · archivo:línea").

### D5. Recordatorio único

- Si el Turn va a terminar bien y quedan hilos sin contestar, el Worker continúa **el mismo Turn** una
  vez, indicando cuáles faltan. Tras un error o una cancelación no hay recordatorio.
- El recordatorio no puede aparecer como mensaje del usuario. Hoy `TurnCollector` muestra como tal
  cualquier mensaje de usuario que no sea el inicial.
- **Primer ticket: comprobar que Pi 1.10.0 lo permite.** El código menciona continuaciones
  `agent_before_settle`, pero no se ha podido verificar en el SDK. Si no es posible, se entrega sin
  recordatorio: el hilo queda en "No reply" con "Resend".

### D6. Persistencia y proyección

- Fuente única: la rama activa del JSONL. Los comentarios del usuario están en sus mensajes, las
  respuestas en las llamadas a la herramienta y la resolución en `custom("comment_thread_resolved")`.
- `BranchTranscriptProjector` construye los hilos en su misma pasada. Una réplica posterior del usuario
  a una resolución reabre el hilo.
- Los hilos se entregan en `SessionSnapshot.commentThreads`, opcional para tolerar Workers antiguos.
- En directo, un evento `CUSTOM` envía los hilos al empezar el Turn, tras el `MESSAGES_SNAPSHOT`, y otro
  cada respuesta. Ambos pasan por el registro de eventos, así que una reconexión los recupera.
- El cliente no interpreta argumentos de herramientas para reconstruir hilos.
- Los mensajes enviados antes de esta función se quedan como texto.

### D7. Resolver

- Una operación RPC nueva, con su ruta en el Bridge y la misma autorización que el resto de la sesión.
- Se rechaza durante un Turn y el botón aparece desactivado: escribir en la rama mientras Pi trabaja es
  el riesgo que `turn_files` ya evita esperando al final.
- No lanza un Turn ni avisa al agente.

### D8. Reubicación en archivos

Función pura en el cliente: recibe el ancla y el contenido actual, y devuelve un rango o "Outdated".

1. Si el fragmento sigue en su posición original, se queda.
2. Si no, se busca coincidencia exacta de líneas completas; con varias, gana la más cercana a la original.
3. Si no hay coincidencia, o el archivo ya no existe, es "Outdated". No hay búsqueda aproximada.

En la vista de diff el contenido cargado es parcial. Se reubica contra el archivo completo, y un hilo
cuya línea queda fuera del diff se lista encima con su número de línea, sin marcarlo "Outdated".

Hay un solo hilo abierto por ancla: comentar donde ya existe uno es replicar. Si está resuelto, se abre
uno nuevo. Los rangos que se solapan sin ser iguales son hilos distintos.

### D9. Interfaz

- **Chat.** Bajo el mensaje, una tarjeta por comentario con el intercambio de ese Turn. Solo la última
  tarjeta de cada hilo permite replicar. Un mensaje sin prompt no muestra burbuja vacía.
- **Respuestas.** El bloque con hilo queda marcado; al pulsar la marca, el hilo se despliega en línea.
- **Archivos.** El hilo se abre en un panel flotante anclado a la línea, evolución del compositor de
  comentarios actual. En móvil es un panel inferior. "Outdated" y resueltos se listan encima del archivo.
- **Barra de archivos.** Aparece si hay pendientes: número, "Open chat" y "Send all".
- **Contador por archivo.** Hilos abiertos más comentarios pendientes nuevos.
- **Subagents.** Siguen siendo de solo lectura, sin hilos.

### D10. Enviar desde un archivo

- La página de archivos no tiene conexión con la sesión. Sus hilos llegan con el render del servidor y
  se actualizan al volver a entrar. Si el Worker no responde, la página funciona sin hilos.
- Enviar desde ella deja una petición de un solo uso, por sesión y fuera de la URL, y navega al chat. El
  chat la consume una vez cargada la sesión y el modelo, y envía solo esos comentarios.
- Recargar o volver atrás no reenvía. Si al llegar hay un Turn en marcha o falta el modelo, no se envía:
  los comentarios siguen pendientes y se avisa.

### D11. Message Edit

- Editar carga el prompt en el composer y convierte los comentarios de ese mensaje en pendientes. El
  borrador y los pendientes anteriores se apartan y vuelven al cancelar.
- Los hilos nacidos en el mensaje editado se reenvían como nuevos; los anteriores conservan su `threadId`.
- Al rebobinar, la proyección descarta sola lo que queda en la Abandoned Branch.

## Testing Decisions

Se prueba el comportamiento visible en los puntos de entrada existentes, no la implementación. Son
pruebas unitarias salvo la última (ADR 0013).

1. **Worker, por su transporte HTTP**, con workspace propio y el Model Gateway simulado. Es el punto
   principal. Cubre: envío con comentarios y respuesta, `threadId` inválido, doble respuesta, respuesta
   parcial con recordatorio, cancelación, resolver y reabrir, Message Edit, recarga desde disco, texto
   con sintaxis reservada y Subagent sin la herramienta. Referencia: las suites `rpc`, `conformance`,
   `turn-files-persistence` y `message-edit`.
2. **Store de sesión del chatbot**: hilos desde el snapshot, eventos en directo, reconexión y envío
   rechazado que devuelve los pendientes. Referencia: `coding-agent-session-store` y `agent-event-reducer`.
3. **Componentes**: tarjetas, panel flotante, barra de archivos, petición de un solo uso y edición con
   comentarios. Referencia: `agent-code-chat-*`, `code-view-frame` y `comment-composer`.
4. **Reubicación**: tabla de casos sobre la función pura (igual, movido, repetido, borrado, fuera del diff).
5. **Un recorrido E2E**: comentar en un archivo, "Send now", ver la respuesta en la tarjeta, recargar y
   resolver. Referencia: `file-browser-navigation`.

El escenario de protocolo del Worker debe incluir la operación nueva y `commentThreads`.

## Out of Scope

- Que el agente abra hilos por su cuenta.
- Hilos en paralelo al agente principal o enviados durante un Turn.
- Escritura letra a letra, estado leído/no leído y panel global de hilos.
- Editar o borrar mensajes de hilo ya enviados.
- Progreso del agente en la página de archivos.
- Comentar razonamiento, herramientas, líneas eliminadas o Artifacts.
- Migrar comentarios enviados con el formato antiguo.

## Further Notes

- Tool Pruning, si se implementa, conserva siempre las herramientas no listadas en su política, así que
  las respuestas no se perderían del contexto.
- Orden sugerido: comprobación de D5; envío, herramienta y proyección en el Worker; store y tarjetas;
  archivos y reubicación; resolver; Message Edit; E2E.
