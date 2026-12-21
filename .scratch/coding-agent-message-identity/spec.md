# Identidad de los mensajes del Coding Agent — diseño

**Estado:** implementado — tickets 01–08 y correcciones de code-review mergeados en `feat/coding-agent-message-identity` (2026-12-17); pendiente sign-off del operador sobre ADR 0019 y merge a `main`.
**Origen:** oportunidad 6 de la revisión de arquitectura del Coding Agent
(*"Unify Active-Branch Transcript Projection and Split TurnRunner Concerns"*), reenfocada tratando
la sesión de Pi como una base de datos append-only donde cada mensaje se persiste siempre con un id
inmutable y nunca se regenera.

**Reporte publicado (fuente):**

- `packages/coding-agent/.pi-prod/artifacts/ai-chatbot/architecture-review/index.html` (EN)
- `packages/coding-agent/.pi-prod/artifacts/ai-chatbot/architecture-review-es/index.html` (ES)

---

## Parte I — Foto actual (as-is, verificado)

---

## 1. Qué dice la oportunidad 6

Tres problemas en el reporte:

1. **Tres recorridos divergentes** para derivar el id de los mensajes de usuario:
   `turn-collector.ts` (entrega encolada a mitad de Turn, **omite `IdDeduper`**),
   `agui-messages.ts` (conversión de historial/snapshot, con `IdDeduper`) y
   `message-edit-target.ts` (resolución del destino de Message Edit, con `IdDeduper`).
2. **`TurnRunner` / `turn-collector.ts` sobrecargados** y un `catch` en `finalizeTurn` que resetea
   `finalizeStarted = false` (abre la puerta a un doble terminal, que envenena reconexiones
   posteriores).
3. **Archivos modificados por Turn solo en `localStorage`** del navegador: se pierden en Turns
   desacoplados y en otros dispositivos, y exigen poda manual en Message Edit (`use-coding-agent.ts`).

Propuesta base del reporte (input externo, no la decisión de este diseño): un
`BranchTranscriptProjector` que recorra `getBranch()` **una sola vez** para emitir mensajes AG-UI,
destinos de Message Edit y los diffs de archivos por Turn persistidos en el snapshot; extraer el
ensamblado de prompts (`/skill:`, adjuntos) a un módulo puro; latch real en `finalizeTurn`; borrar
`hydrateState`, `UnknownAguiEvent` y la persistencia de `turn-files` en `localStorage`.

Con el rediseño de identidad como DB, el proyector **ya no necesita un `IdDeduper` sembrado**:
simplemente lee ids persistidos.

---

## 2. El problema de fondo: ids que se **derivan** en varios sitios

### 2.1 Por qué hoy se derivan

Pi **no da id por mensaje**. En `@earendil-works/pi-ai` (`0.85.1` y `1.10.0`):

```ts
interface UserMessage       { role: "user";       content: …; timestamp: number }
interface AssistantMessage  { role: "assistant";  content: …; …; timestamp: number; responseId?: string }
interface ToolResultMessage { role: "toolResult"; toolCallId: string; …; timestamp: number }
```

Lo que sí tiene id nativo es la **entrada de sesión** (`SessionEntryBase { type, id, parentId,
timestamp }`, generado por `SessionManager.appendMessage` con `randomUUID().slice(0, 8)`), pero se
crea **después**: Pi appendea el mensaje en `message_end` y no permite pasar un `id` pre-generado
(ni en `0.85.1` ni en `1.10.0`), mientras que el streaming AG-UI necesita el `messageId` desde
`message_start` y la UI optimista desde el envío del usuario. Por eso hoy el id se deriva de datos
presentes en ambos lados (`timestamp`, `toolCallId`, y `clientMessageId` solo para el primer
mensaje de usuario del Turn).

### 2.2 Dónde se deriva hoy (verificado)

| Rol | En vivo | Historial / snapshot |
|---|---|---|
| Usuario | `turn-collector.ts`: sello `clientMessageId` **solo en el primer mensaje del Turn**; entrega encolada a mitad de Turn → `userMessageId(timestamp)` **sin `IdDeduper`** y con fallback `crypto.randomUUID()` | `agui-messages.ts` (`convertPiMessagesToAgui`): `clientMessageId ?? u-<timestamp>` + `IdDeduper` |
| Usuario (Message Edit) | `use-coding-agent.ts` **reutiliza `branchFromMessageId`** al añadir el mensaje editado | `message-edit-target.ts` (`resolveUserMessageEntry`): `clientMessageId ?? u-<timestamp>` + `IdDeduper` recorriendo `getBranch()` |
| Asistente | `pi-to-agui-translator.ts` en `message_start`: `a-<timestamp>` (o UUID) + `messageIdDeduper` **por Turn** | `agui-messages.ts`: `a-<timestamp>` + `IdDeduper` **de toda la rama** |
| Razonamiento | `<id del asistente>-reason` | igual |
| Resultado de herramienta | traductor (en `tool_execution_end`): `tool-result-<id remapeado por toolIdMap>` (o UUID) | conversor: `tool-result-<toolCallId crudo>` |

### 2.3 Divergencias entre recorridos: el mismo mensaje recibe ids distintos

Divergencia = el mismo mensaje lógico obtiene un id distinto según qué recorrido lo derive (vivo,
historial/snapshot o Message Edit), o dos mensajes distintos comparten id (Message Edit).

- **Mensajes de usuario encolados** (Steering / follow-up): en vivo `u-<ts>` sin deduper y sin
  `clientMessageId`; al recargar, con deduper. Con colisión en el mismo milisegundo el id cambia.
  Sin `timestamp` numérico, en vivo es un UUID aleatorio que el historial no reproduce y Message
  Edit no lo encuentra.
- **Asistente**: el deduper en vivo es por Turn y el de lectura abarca toda la rama; además del
  fallback `crypto.randomUUID()` cuando falta `timestamp`.
- **Resultados de herramientas**: cuando un modelo emite `toolcall_start` sin `id`, el traductor
  genera uno (`unmappedToolCalls` → `generatedId`) y remapea `realToolCallId → generatedId`. En
  vivo el `messageId` es `tool-result-<generatedId>`; al recargar, `tool-result-<toolCallId real>`.
  *(Nota: `groupItems` en el cliente agrupa tool results con tool calls por `toolCallId`, no por
  `messageId`, pero el `messageId` de AG-UI diverge igualmente.)*
- **Mensajes de usuario de Subagent**: hoy no se sellan (`trackClientMessages: false`,
  `emitMessagesSnapshot: false`); solo pasan por derivación en lectura.
- **Message Edit**: hoy `use-coding-agent.ts` reutiliza `branchFromMessageId` en el mensaje nuevo,
  dejando dos entradas distintas de la misma sesión (rama abandonada y rama activa) con el mismo
  `clientMessageId`.

### 2.4 Estado actual verificado en el repositorio

- Las oportunidades **#3** (`bridge-rpc-seam`, ADR 0016), **#4** (`coding-agent-workspace`, ADR
  0017) y la consolidación del bridge (ADR 0018) **ya están implementadas**. No hay prerequisitos
  bloqueantes fuera de esta oportunidad.
- `turn-runner.ts` tiene 632 líneas y `turn-collector.ts` 428 líneas. El `catch` sin latch real en
  `finalizeTurn` sigue en `turn-collector.ts`.
- Los tres recorridos de derivación de ids de usuario siguen activos.
- `turn-files` sigue en `localStorage`, con poda manual en Message Edit (`use-coding-agent.ts`).
- `hydrateState` solo lo llaman tests.
- Pi instalado: `@earendil-works/pi-coding-agent@0.85.1`; última publicada en npm: **`1.10.0`**.

---

## 3. Hechos verificados de Pi (`0.85.1` y `1.10.0`)

Verificados directamente en el código compilado de `@earendil-works/pi-coding-agent`,
`@earendil-works/pi-agent-core` y `@earendil-works/pi-ai`. Las limitaciones de diseño que imponen
están en **Parte II · §5**.

| # | Hecho verificado en Pi |
|---|---|
| **F1** | `SessionManager.appendMessage(message)` genera `entry.id` en `message_end` y no acepta id externo (ni en `0.85.1` ni en `1.10.0`) |
| **F2** | **Nosotros instanciamos `SessionManager`** en solo dos sitios (`SessionRegistry` y `CodingAgentWorkspace.runSubagent`) y **todo** mensaje persistido (`user`, `assistant`, `toolResult`, `system`, `bashExecution`) pasa por `sessionManager.appendMessage` |
| **F3** | Orden exacto de `_handleAgentEvent` en `agent-session.js`: (1) hook de extensión (`_emitExtensionEvent`) → (2) `session.subscribe` (`_emit`) → (3) `sessionManager.appendMessage` |
| **F4** | En `pi-agent-core` (`streamAssistantResponse`), `message_start` y `message_update` emiten **`{ ...partialMessage }`** (clon superficial) mientras que `message_end` emite **`finalMessage`** (objeto original) |
| **F5** | En `pi-agent-core`, `tool_execution_end` se emite **antes** de `createToolResultMessage()`, y `PiToAguiTranslator` emite `TOOL_CALL_RESULT` en `tool_execution_end` |
| **F6** | Para mensajes `user` (prompt, `steer`, `followUp`), `pi-agent-core` **nunca clona** el objeto: la misma referencia viaja desde la creación/cola hasta `message_start`, `message_end` y `appendMessage` |
| **F7** | `SessionManager._persist` serializa con `JSON.stringify(entry)`; `convertToLlm` y `transformMessages` preservan campos extra; todos los adapters de `pi-ai` (`openai-*`, `anthropic-*`, `google-*`, `bedrock`) construyen payloads nuevos leyendo solo campos conocidos |
| **F8** | En Pi `1.10.0`, `appendMessage` también persiste `role: "system"` (cambios dinámicos de tools) |
| **F9** | En Pi `1.10.0`: `SessionManager._appendEntry` hace rollback en memoria si falla disco, hace flush al primer mensaje `user` (`#10000`), `navigateTree` corrige el caso de `user` en la hoja (elimina el hack de `turn-runner.ts`), y `turn_end` expone `messageEntryId` |
| **F10** | `getBranch()` devuelve **raíz → hoja** (`path.reverse()`), no hoja → raíz |

---

## Parte II — Diseño (to-be)

---

## 4. Principios de diseño perseguidos

Tratamos la sesión de Pi (el árbol JSONL gestionado por `SessionManager`) como nuestra **única
base de datos de mensajes**, con tres reglas estrictas:

1. **PK autogenerada en un único dueño (`NOT NULL UNIQUE`):** **solo el Worker** (la capa de
   sesión/DB) genera `messageId: string` persistentes. Ningún cliente ni caller externo inventa ni
   inyecta claves primarias, y ningún `SessionMessageEntry` entra en la sesión sin un `messageId`
   opaco y único (garantizado en `SessionManager.appendMessage`).
2. **Coherencia vivo = persistido (R1):** todo mensaje emitido al cliente por streaming o snapshot
   lleva exactamente el `messageId` que se persiste en disco. El traductor **nunca inventa ni deriva
   ids**: solo lee los ids que le entrega el gestor de identidad de la sesión.
3. **Lectura pura sin regeneración (R2):** leer la sesión nunca calcula hashes, timestamps ni
   dedupers. Cada fila devuelve su id ya persistido:
   ```ts
   const id =
     nonEmptyString(entry.message.messageId) ??
     nonEmptyString(entry.message.clientMessageId) ?? // compat con sesiones previas en disco
     entry.id;                                        // PK persistida de Pi para histórico antiguo
   ```
   Incluso las sesiones históricas anteriores a este cambio obtienen un id estable ya persistido en
   disco (`entry.id`), jamás regenerado al vuelo.

---

## 5. Limitaciones de diseño impuestas por Pi

Cada fila es una restricción que el diseño debe respetar y el hecho verificado que la impone
(referencias `F#` a la tabla de Parte I §3). El diseño de §6 satisface cada una.

| # | Limitación de diseño | Por qué (hecho verificado en Pi) |
|---|---|---|
| **L1** | La PK de streaming no puede salir de `SessionEntry.id`: hay que pre-generarla antes del append | **F1:** `SessionManager.appendMessage(message)` genera `entry.id` en `message_end` y no acepta id externo |
| **L2** | La garantía `NOT NULL`/`UNIQUE` solo puede imponerse en una única puerta: `appendMessage` | **F2:** todo mensaje persistido (`user`, `assistant`, `toolResult`, `system`, `bashExecution`) pasa por `sessionManager.appendMessage`, que instanciamos solo en dos sitios |
| **L3** | El id debe asignarse/resolverse antes del traductor: el único punto anterior a `session.subscribe` y a `appendMessage` es el hook de extensión | **F3:** orden de `_handleAgentEvent`: hook de extensión → `session.subscribe` → `sessionManager.appendMessage` |
| **L4** | No se puede correlacionar la identidad del asistente por referencia de objeto (`WeakMap<PiMessage, id>`) | **F4:** `message_start`/`message_update` emiten `{ ...partialMessage }` (clon) y `message_end` el `finalMessage` original; solo hay un `AssistantMessage` en vuelo a la vez (incluso en `auto_retry`) |
| **L5** | El id de `toolResult` no puede depender del objeto `ToolResultMessage` en el momento de emitir `TOOL_CALL_RESULT` | **F5:** `tool_execution_end` se emite antes de `createToolResultMessage()` |
| **L6** | Para `user`, el id debe sellarse sobre el objeto del mensaje para que llegue intacto a `appendMessage` | **F6:** `pi-agent-core` nunca clona los mensajes `user`: la misma referencia viaja hasta `message_end` y `appendMessage` |
| **L7** | El id debe persistir dentro de `entry.message` (no en un nodo aparte) para sobrevivir compactación y `navigateTree` sin llegar al LLM | **F7:** `_persist` serializa `entry` con `JSON.stringify`; `convertToLlm`/`transformMessages` preservan campos extra y los adapters de `pi-ai` ignoran campos desconocidos |
| **L8** | El proyector AG-UI debe ignorar `role: "system"` y la guarda DB no puede tratarlo como anomalía | **F8:** Pi `1.10.0` también persiste `role: "system"` en `appendMessage` |
| **L9** | Sin Pi `1.10.0` el modelo DB arrastra workarounds (persistencia sin rollback/flush, `navigateTree` con `user` en la hoja) | **F9:** `1.10.0` añade rollback en memoria, flush al primer `user`, corrige `navigateTree` y expone `messageEntryId` en `turn_end` |
| **L10** | La lectura debe asumir el orden raíz → hoja (y el comentario actual de `message-edit-target.ts` es incorrecto) | **F10:** `getBranch()` devuelve raíz → hoja (`path.reverse()`) |

---

## 6. Arquitectura de identidad: dos componentes pequeños

### 6.1 Puerta de persistencia (`attachMessageIdentityGate`)

En el único helper que crea o abre un `SessionManager` (usado por `SessionRegistry` y
`CodingAgentWorkspace.runSubagent`), envolvemos `sessionManager.appendMessage(message)`:

- Mantiene un `Set<string>` con los ids existentes en la sesión, sembrado al `open()` leyendo
  `readPersistedMessageId(entry)` (`messageId ?? clientMessageId ?? entry.id`) de `getEntries()` y
  **tolerando** duplicados históricos ya presentes en disco (de Message Edits previos a este
  cambio).
- **Invariante `NOT NULL`:** si `message.messageId` está ausente o vacío:
  - Si `message.role` es `"user" | "assistant" | "toolResult"`, registra un `log.warn` de anomalía
    (`session.message_id_missing_at_persist`) porque en operación normal ya debe venir sellado antes
    de llegar aquí.
  - Asigna `message.messageId = crypto.randomUUID()` (si el objeto estuviera congelado, pasa una
    copia `{ ...message, messageId }`) antes de delegar al `appendMessage` original. Esto cubre
    automáticamente caminos que no pasan por `message_end` (`bashExecution`, `system`, extensiones
    de terceros).
- **Invariante `UNIQUE` (fail-fast):** si `message.messageId` ya existe en el `Set` de la sesión,
  registra `log.error` (`session.duplicate_message_id_at_persist`) y **lanza excepción (`throw`)**
  antes de escribir al JSONL. Como el Worker es el único generador de PKs (`crypto.randomUUID()`),
  un duplicado es siempre un bug interno; en `pi-agent-core`, `agent.js` hace `await` sobre los
  listeners, así que el `throw` propaga limpiamente por `session.prompt()` → `RUN_ERROR` sin
  corromper el JSONL. Tras un `appendMessage` exitoso, añade el id al `Set`.

> **Contrato del campo en disco:** el almacén se encapsula tras helpers dedicados
> (`readPersistedMessageId(entry)`, `stampMessageId(message, id)`). Usamos el campo
> `message.messageId` en `entry.message` por atomicidad con el append y por no alterar la
> topología del árbol (`navigateTree`, `firstKeptEntryId`, compactación). Un test social de
> round-trip a disco con Pi real verifica el contrato.

### 6.2 Gestor de identidad de sesión (`SessionMessageIdentity`)

Una instancia por sesión activa —**único generador de `messageId` persistentes junto con la puerta
DB**—, creada y asociada al `SessionManager` envuelto en el mismo helper de
`attachMessageIdentityGate` (resuelta vía `WeakMap<SessionManager, SessionMessageIdentity>` para
que cualquier punto con acceso al `SessionManager` obtenga la misma instancia sin estado global por
proceso). Se comparte entre:

- la **extensión first-party de identidad**: resuelta con `ctx.sessionManager` en cada hook y
  registrada **incondicionalmente en `makeCreateRuntime`** (no solo en
  `CodingAgentWorkspace.createExtensionFactories`), de modo que cubre sesiones padre, recargas de
  disco, Subagents y `SessionRegistry` standalone en tests por igual,
- **`TurnCollector`**: registra el `promptUserId` recién acuñado al abrir un Turn y llama a
  `identity.resetTurn()` en `stop()` limpiando **todo** el estado en vuelo del Turn
  (`pendingPromptUser`, `activeAssistantId` y `toolResultIds`), de modo que nunca queden ids
  colgados si un prompt, stream o tool paralelo falla o se aborta a mitad de camino,
- **`PiToAguiTranslator`**: recibe `SessionMessageIdentity` (o un puerto mínimo de lectura/emisión)
  inyectado en `TranslatorContext` y nunca deriva ids por su cuenta (manteniendo alineado el
  re-export en `packages/chatbot/lib/features/code/pi-to-agui-translator.ts`).

La extensión corre **antes** que `session.subscribe` y **antes** que `appendMessage`. Así tanto la
escritura como el flujo de identidad son centralizados y unidireccionales:

```
SessionMessageIdentity (Worker — único generador de PKs, 1 por SessionManager)
   ├──► Hook extensión (autogenera/sella message.messageId en message_start / message_end)
   │        └──► SessionManager.appendMessage (DB gate: NOT NULL + UNIQUE fail-fast)
   └──► TurnCollector / PiToAguiTranslator (leen el mismo id para streaming y snapshot)
```

### 6.3 Ciclo de vida por tipo de mensaje

Todos los `messageId` persistentes nacen dentro del Worker, en el momento más tardío posible antes
de emitirse al cliente o escribirse en disco:

| Mensaje | Dónde se autogenera el UUID (Worker) | Cómo llega al cliente y a `appendMessage` |
|---|---|---|
| **Usuario — inicio de Turn** (prompt normal, Message Edit, Turn desacoplado `actions.ts`, Subagent) | `startTurnCollector` (`promptUserId = crypto.randomUUID()`) | 1) Si `emitMessagesSnapshot` está activo, `MESSAGES_SNAPSHOT` (emitido justo tras `RUN_STARTED`) ya lleva `promptUserId` en `userTail`, preservando `lastClientMessage.content` (adjuntos/imágenes) pero sobrescribiendo `id: promptUserId`. 2) Se registra `{ id: promptUserId, clientPromptText }` en `SessionMessageIdentity` (tanto en padre como en Subagent, con limpieza en `stop()`). 3) En `message_start` de `user`, el hook lo consume y estampa `message.messageId` (y `clientPromptText`) en sitio (F6); en `message_end` solo actúa como fallback idempotente si `!readMessageId(event.message)` (nunca sobrescribe un `messageId` ya sellado). En Message Edit, tras `rewindForMessageEdit`, la nueva rama recibe siempre una PK nueva por construcción. |
| **Usuario encolado (`followUp` / `steer`)** | Hook de extensión en `message_start` (al recibir un `user` sin `pendingPromptUser` ni `messageId` previo) | Mientras está encolado **no** existe en `agent.messages` (solo se pinta texto plano en el chip / `SteeringPendingBubble` vía `pendingQueues`). Al entregarse a mitad de Turn, el hook en `message_start` genera `crypto.randomUUID()` y estampa `message.messageId` (en `message_end`, fallback idempotente solo si falta `messageId`); acto seguido `turn-collector` (`session.subscribe`, identificando mensajes entregados a mitad de Turn por `messageId !== promptUserId`) lee `readPersistedMessageId(event.message)` y emite `TEXT_MESSAGE_START/CONTENT/END`, y `appendMessage` persiste exactamente ese mismo id. |
| **Asistente (`AssistantMessage`)** | Hook de extensión en `message_start` | Solo existe un `AssistantMessage` en vuelo a la vez (en `auto_retry`, cada intento emite su propio par `message_start` → `message_end` y persiste su propia entrada, así que cada intento recibe un UUID propio). En `message_start`, el hook genera `activeAssistantId = crypto.randomUUID()` y lo pone en `event.message` (el clon). El traductor lee `identity.currentAssistantId()` sin inventar nada. En `message_end`, el hook consume `takeActiveAssistantId() ?? crypto.randomUUID()` y devuelve `{ message: { ...event.message, messageId } }` para que Pi haga `_replaceMessageInPlace` sobre `finalMessage` **antes** de `session.subscribe` y `appendMessage`. |
| **Razonamiento (`thinking`)** | Sub-bloque del `AssistantMessage` | `${assistantId}-reason`: proyección 1:1 de la PK inmutable del asistente. No es una segunda fila en la DB ni requiere deduper; nunca colisiona ni cambia entre vivo y recarga. |
| **Resultado de herramienta (`ToolResultMessage`)** | `SessionMessageIdentity` en `tool_execution_end` (`Map<realToolCallId, messageId>`) | Camino normal: en `tool_execution_end`, el traductor solicita `identity.getOrCreateToolResultId(realToolCallId)` y emite `TOOL_CALL_RESULT` con ese `messageId`; acto seguido Pi crea `toolResultMessage` y dispara `message_end`, donde el hook hace `identity.takeToolResultId(event.message.toolCallId)` y estampa exactamente ese `messageId` antes de `appendMessage`. Camino fallback (`message_end` sin `tool_execution_end` previo): como el hook corre antes que el traductor (F3), el hook genera un UUID y lo estampa en `event.message.messageId`, y la rama `message_end` de `PiToAguiTranslator` lee `readPersistedMessageId(event.message)` sin acuñar otro. Soporta herramientas en paralelo y fallos por truncamiento (`failToolCallsFromTruncatedMessage`). |
| **Otros (`bashExecution`, `system`, extensiones externas)** | Puerta DB (`appendMessage`) | Si llegan sin `messageId`, la guarda `NOT NULL` les asigna `crypto.randomUUID()` al persistir. |

#### 6.3.1 Render optimista en cliente y reconciliación

El **único** mensaje que el cliente pinta optimísticamente en `agent.messages` antes de recibir
respuesta del Worker es el mensaje `user` recién enviado en `use-coding-agent.ts` (ventana de
~20–50 ms hasta `RUN_STARTED`):

- **Sin `clientId` en el protocolo:** `use-coding-agent.ts` inserta un mensaje temporal con un id
  efímero local (`optimistic-${crypto.randomUUID()}`). Inmediatamente tras `RUN_STARTED`, el Worker
  emite `MESSAGES_SNAPSHOT` con `[...rama, mensajeUserConPromptUserId]` y `@ag-ui/client` reemplaza
  `agent.messages` automáticamente. Durante esa ventana `isRunning === true`, así que nada en la UI
  ancla estado al id optimista (Message Edit está bloqueado; Response Comments y `turn-files` solo
  apuntan a mensajes `assistant`).
- **Sin parpadeo de animación en React:** como `AgentConversation` usa `key={block.id}` (derivado
  de `items: AgentItem[]` vía `buildConversationBlocks`) y `UserMessage` tiene una animación de
  entrada (`<motion.div initial={{ y: 5, opacity: 0 }}>`), cambiar `message.id` de `optimistic-...`
  al UUID del Worker remontaría la burbuja y repetiría la animación. Para evitarlo sin tocar el
  protocolo, `use-coding-agent.ts` mantiene un mapa efímero por sesión (`renderKeyByMessageId`) y
  un `pendingOptimisticIdRef`: cuando llega el `MESSAGES_SNAPSHOT` del Turn recién lanzado con el
  último mensaje `user`, asocia `lastUserMessage.id → optimisticId` y limpia `pendingOptimisticIdRef`
  (que también se limpia en `onRunFailed` / `catch` de `sendMessage`, en `loadSnapshot()` y al
  cambiar `sessionId`). El `renderKey` se propaga hasta `AgentConversation` (p. ej. como prop
  `renderKeyByMessageId` vía `agent-code-chat.tsx` o `renderKey?: string` en
  `AgentItem`/`ConversationBlock`) únicamente para estabilizar la `key` de React (`AgentMessage`'s
  `areEqual` sigue comparando `message.id`, actualizando `onEdit` al id persistido sin remontar
  `UserMessage`).

### 6.4 Post-condición de coherencia al cerrar el Turn

Con la puerta DB garantizando `NOT NULL UNIQUE` en escritura, la post-condición al cerrar el Turn
se enfoca en verificar **coherencia vivo ↔ persistido**:

- Verifica solo ids de filas reales persistidas (`user`, `assistant`, `toolResult`): normaliza
  `REASONING_MESSAGE_CHUNK` (`${assistantId}-reason` → `assistantId`) y solo registra
  `promptUserId` si `MESSAGES_SNAPSHOT` se llegó a emitir.
- En cierre normal (`RUN_FINISHED`), cada `messageId` emitido durante el Turn debe existir en
  `getBranch()` con ese mismo `messageId`; si falta alguno, registra una anomalía estructurada en
  trazas (`log.error`) en el mismo Turn (sin mutar ni reescribir el JSONL).
- En cierre con error o aborto (`RUN_ERROR`), si un stream cayó antes de `message_end` Pi
  intencionadamente no persiste el mensaje incompleto: la discrepancia se registra como `log.warn`
  (o se limita la verificación de `log.error` a mensajes cuyo `message_end` sí se completó),
  evitando falsos positivos de `log.error` en caídas de red.

---

## 7. Actualización a Pi `1.10.0`

**Decisión:** actualizar `@earendil-works/pi-coding-agent` de `0.85.1` a **`1.10.0`** como primer
paso preparatorio de esta oportunidad.

**Qué aporta directamente al diseño:**

1. **Persistencia más cercana a una DB real:** flush a disco en el primer mensaje `user` (`#10000`,
   no se pierde el prompt si el primer Turn falla) y rollback en memoria si falla el I/O en
   `_appendEntry`.
2. **`navigateTree` corregido para mensajes `user` en la hoja:** permite eliminar el workaround
   manual de `turn-runner.ts` (`if (manager.getLeafId() === target.entryId) ...`).
3. **`turn_end` con `messageEntryId` y `toolResultEntryIds`:** disponible para anclar metadatos de
   Turn como `turn-files` dentro de la misma sesión de Pi.

**Superficie de cambio a absorber en el upgrade:**

- `session.steer` / `session.followUp` devuelven `QueuedInputDisposition` y aceptan `{ source }`
  (comprobar en `turn-runner.ts` cómo tratar una disposición distinta de encolado en lugar de
  ignorarla).
- `preflightResult` recibe `PromptDisposition`.
- `SessionMessageEntry` puede contener `role: "system"` (el proyector debe ignorarlo limpiamente).
- Al retirar el workaround manual de `turn-runner.ts` para `navigateTree` en la hoja, verificar
  explícitamente tanto `user` en la hoja con padre (`parentId !== null`) como el primer `user` de la
  sesión en la hoja (`parentId === null`, que antes invocaba `resetLeaf()`).
- Verificar estáticamente y con `pnpm verify:full` las 5 extensiones first-party, los paquetes Pi
  externos (`additionalExtensionPaths` / `install-packages.ts`) y toda la suite del monorepo.

---

## 8. Impacto en protocolo y cliente

Con la generación de PKs 100 % centralizada en el Worker, **la superficie de cambio en protocolo
para identidad de mensajes es cero**:

- **`PendingQueues` (`protocol.ts`), `followUp` y `steer`:** sin cambios (`{ steering: string[];
  followUp: string[] }` y `(sessionId, text)` intactos).
- **`sendPrompt` (RPC) y `actions.ts`:** sin nuevo parámetro `userMessageId` ni validaciones de
  unicidad externas; el Worker siempre autogenera el id del prompt al abrir el Turn.

La **única ampliación de protocolo** de la oportunidad 6 corresponde a la persistencia de
`turn-files` (§9.2), de forma retrocompatible durante el rollout (igual que `pending?: PendingQueues`):

- **`SessionSnapshot` (`session-queries.ts`, `worker-client.ts`, `chatbot/types.ts`,
  `testing/scenario.ts`, `rpc-trace.ts`):** añade `turnFiles?: Record<string, TurnChangedFile[]>`
  (serializable en JSON — nunca `Map` — y opcional para workers anteriores).
- **`FILES_CHANGED_EVENT` (`agui-event.ts` y `chatbot/turn-files.ts`):** añade
  `assistantMessageId?: string` para que el evento en vivo y la entrada `custom("turn_files")` en
  disco compartan exactamente el mismo ancla (fallback al último `assistant` en clientes/workers
  mixtos durante el rollout).

En **`use-coding-agent.ts` y UI:**

- El mensaje optimista (envío normal y Message Edit) usa un id efímero local
  (`optimistic-${crypto.randomUUID()}`), dejando de reutilizar `branchFromMessageId`.
- Un mapa efímero por sesión `renderKeyByMessageId` (propagado a `AgentConversation`) mantiene
  estable la `key` de React de la burbuja de usuario cuando `MESSAGES_SNAPSHOT` sustituye el id
  optimista por el UUID persistido del Worker, evitando re-disparar la animación de `UserMessage`
  (con limpieza del `pendingOptimisticIdRef` en `onRunFailed`/`catch`, `loadSnapshot()` y cambio de
  `sessionId`).
- `turnFiles` se hidrata desde `SessionSnapshot` tanto en el seed SSR como en `loadSnapshot()`,
  eliminando `loadTurnFiles`/`persistTurnFiles` de `localStorage` y `displaced.turnFiles`.

---

## 9. Relación con el resto de la oportunidad 6

Una vez que la sesión de Pi actúa como DB con ids inmutables, el resto de la oportunidad 6 encaja
de forma natural alrededor de la misma sesión:

1. **`BranchTranscriptProjector` único (`src/agui/`):** dueño único de la lectura de
   `sessionManager.getBranch()` y del helper `readPersistedMessageId(entry)`:
   - `projectBranchTranscript(session)` recorre `getBranch()` **una sola vez** (para
     `getSessionSnapshot` y `getSessionMessages`) y devuelve:
     - `messages`: mensajes AG-UI proyectados directamente con sus ids persistidos (sin `IdDeduper`
       ni derivación por timestamps).
     - `userEntriesById`: mapa `messageId → { entryId, parentId }`.
     - `turnFiles`: `Record<string, TurnChangedFile[]>` leído de entradas `custom`
       (`customType: "turn_files"`) en la propia rama activa.
   - `findUserEntryById(manager, messageId)` (en el mismo módulo, compartiendo
     `readPersistedMessageId(entry)`) resuelve el destino de `rewindForMessageEdit` sin codificar
     adjuntos en base64 innecesariamente (reemplaza `message-edit-target.ts`).
2. **`turn-files` persistidos en la sesión de Pi (fuera de `localStorage`):**
   - **Regla de anclaje:** `finalizeTurn` selecciona el **último mensaje `assistant` renderizable**
     (con texto no vacío, `thinking` o `toolCalls`) producido **en el Turn actual**. Nunca ancla a
     un `assistant` de un Turn anterior ni a un `assistant` vacío de error/aborto (que
     `buildConversationBlocks` no renderiza); si el Turn no produjo ningún `assistant` renderizable,
     no persiste ni emite `FILES_CHANGED_EVENT`.
   - Al cerrar un Turn con archivos modificados y ancla válida, `finalizeTurn` persiste
     `sessionManager.appendCustomEntry("turn_files", { runId, assistantMessageId, files })` y emite
     `FILES_CHANGED_EVENT` con `{ runId, assistantMessageId, files }`.
   - **Nota de timing con `_handlePostAgentRun`:** `finalizeTurn` se dispara en `agent_end` en
     paralelo con `_handlePostAgentRun()` de Pi (auto-compactación / flush); `getBranch()` preserva
     tanto entradas `compaction` como `custom("turn_files")`, y conviene verificar explícitamente el
     caso de retry por overflow-compaction para no cerrar el Turn prematuramente.
   - `SessionSnapshot` incluye `turnFiles` proyectados desde la rama activa (hidratados en SSR y
     `loadSnapshot()`).
   - Turns desacoplados y otros dispositivos ven las tarjetas; al hacer **Message Edit**,
     `navigateTree` abandona la rama y los `turn-files` de esa rama desaparecen automáticamente de
     `getBranch()` sin `localStorage` ni `displaced.turnFiles` (y en memoria, `onMessagesSnapshotEvent`
     puede podar `prev.turnFiles` contra los ids sobrevivientes en ~3 líneas).
3. **`TurnRunner` / `TurnCollector` enfocados:**
   - Extraer la expansión de `/skill:` y adjuntos a un `PromptAssembler` puro (con `readSkillFile`
     inyectable, `readFileSync` por defecto, para testearlo sin disco).
   - **Latch real en `finalizeTurn`:** eliminar `finalizeStarted = false` del bloque `catch` en
     `turn-collector.ts` para impedir dobles terminales.
4. **Limpieza:**
   - Borrar `IdDeduper`, `userMessageId`, `assistantMessageId`, `toolResultMessageId` (solo queda el
     helper `reasoningMessageId(assistantId)` para el sub-bloque de thinking).
   - Borrar `hydrateState` (código muerto solo usado en tests), `UnknownAguiEvent` (exhaustividad
     estricta de `KnownAguiEvent`) y la persistencia de `turn-files` en `localStorage`.

**Orden recomendado de ejecución:**

1. **Upgrade a Pi `1.10.0`** (aislado y verificado con `pnpm verify:full`).
2. **Identidad DB de mensajes** (`attachMessageIdentityGate` + `SessionMessageIdentity` + extensión
   de identidad + reconciliación de `renderKey` optimista en `use-coding-agent.ts`).
3. **Proyector único y cierre de oportunidad 6** (`BranchTranscriptProjector`, `turn-files` como
   custom entry en la sesión + `SessionSnapshot`, `PromptAssembler`, latch real en `finalizeTurn`,
   borrado de `localStorage` / `IdDeduper` / `hydrateState`, más **ADR 0019** y actualización de
   ADR 0015 y `packages/coding-agent/AGENTS.md`).

---

## 10. Lo que se simplifica y lo que cambia

**Se simplifica:**

- **Un único dueño en escritura y lectura:** solo el Worker autogenera `messageId` persistentes
  (cero cambios de protocolo en `PendingQueues`, `sendPrompt`, `followUp` ni `steer`).
- `IdDeduper` y la derivación por `timestamp` / `toolCallId` desaparecen por completo.
- Tres recorridos de ids (`turn-collector.ts`, `agui-messages.ts`, `message-edit-target.ts`) se
  colapsan en lectura pura dentro de `BranchTranscriptProjector`.
- Ningún mensaje nuevo puede persistirse sin `messageId` (garantía en `appendMessage`).
- Se eliminan todas las divergencias de §2.3 y el workaround de `navigateTree` en hoja.
- `turn-files` deja de depender de `localStorage` y de poda manual en Message Edit.

**Impacto a contemplar:**

- Actualizar tests y mocks que construyen ids sintéticos (`u-<ts>`, `a-<ts>`,
  `tool-result-${toolCallId}`, `tests/mocks/worker/profile.ts`,
  `reasoning-text-collision.test.ts`, tests de ADR 0015 que comprobaban reutilización de
  `branchFromMessageId`).
- Mantener el contrato de lectura compatible con sesiones ya guardadas en disco
  (`messageId ?? clientMessageId ?? entry.id`).
- **Sesiones históricas y `turn-files`:** al eliminar `localStorage`, los Turns completados antes
  del despliegue (sin entradas `custom("turn_files")` en su JSONL) dejarán de mostrar la tarjeta de
  archivos modificados al recargar (consecuencia limpia y aceptada).
- **Documentación y ADRs:** registrar **ADR 0019** (identidad inmutable DB de mensajes +
  `turn-files` en sesión), añadir nota de actualización en **ADR 0015** (identidad nueva en Message
  Edit y retirada de `localStorage`), y actualizar `packages/coding-agent/AGENTS.md` (extensión
  first-party de identidad + `BranchTranscriptProjector`).
- Estado cliente anclado a ids (**Response Comments**, **`turn-files`**, **Message Edit**) sigue
  funcionando sin cambios de modelo porque todos reciben ids estables que nunca se regeneran.

---

## 11. Verificaciones obligatorias durante la implementación

- [x] **Upgrade Pi `1.10.0`:** compilar y pasar `pnpm verify:full` antes de introducir cambios de
      identidad; comprobar firmas/retorno de `steer`/`followUp` (`QueuedInputDisposition`),
      `preflightResult`, manejo de `role: "system"`, paquetes Pi externos
      (`additionalExtensionPaths`), y `navigateTree` en hoja para ambos casos (`parentId !== null` y
      `parentId === null` en el primer mensaje de usuario).
- [x] **Test social de round-trip en disco (ADR 0013):** ejecutar un Turn real con prompt,
      `followUp` promovido a `steer`, `assistant` con thinking + herramientas en paralelo y
      Subagent; reabrir la sesión desde disco y verificar que cada mensaje (usuario, encolado,
      asistente, reasoning, toolResult, Subagent) conserva exactamente el mismo id emitido en vivo.
- [x] **Test de `auto_retry`:** verificar que dos intentos consecutivos del asistente (el primero
      fallido, el segundo exitoso) reciben y persisten dos `messageId` distintos sin colisión.
- [x] **Test de compactación, `turn-files` y Message Edit:** verificar que `messageId` y
      `turn-files` sobreviven a compactación, que `turn-files` ancla al último `assistant`
      renderizable del Turn actual (incluyendo múltiples `assistant`, error tras editar archivos y
      Turn fallido sin `assistant`), que SSR + `loadSnapshot()` hidratan `turnFiles`, y que al
      editar un mensaje (con id nuevo) la rama abandonada y sus `turn-files` desaparecen de
      `getBranch()` mientras la nueva rama mantiene unicidad de ids en toda la sesión.
- [x] **Test de la puerta DB (`appendMessage`) y post-condición:** verificar que un mensaje que no
      pasa por `message_end` (p.ej. `bashExecution` o `system`) recibe `messageId` en
      `appendMessage`, que un intento de insertar un `messageId` duplicado dispara `log.error` +
      `throw` (fail-fast) antes de escribir al JSONL, y que un `RUN_ERROR` / aborto a mitad de
      stream no genera falsos `log.error` en la post-condición.
- [x] **Test de compatibilidad histórica:** cargar una sesión JSONL antigua (sin `messageId`, con y
      sin `clientMessageId`, incluyendo duplicados históricos de `clientMessageId` de Message Edits
      previos) y comprobar que `open()` siembra sin fallar y lee `clientMessageId ?? entry.id` de
      forma estable sin regenerar ids.
- [x] **Test de render optimista y reconciliación:** comprobar que el mensaje optimista de
      `use-coding-agent.ts` se reemplaza limpiamente por el `messageId` del Worker al llegar
      `MESSAGES_SNAPSHOT` (tanto en envío normal como en Message Edit) conservando una `key` de
      React estable en `AgentConversation` sin remontar la burbuja, y que `pendingOptimisticIdRef`
      se limpia ante error, `loadSnapshot()` y cambio de sesión.
- [x] **Barrido en `chatbot`:** confirmar que ningún consumidor depende de los prefijos retirados
      (`u-`, `a-`, `tool-result-`) ni de `localStorage` para `turn-files`.

---

## Apéndice — Decisiones descartadas (para no re-litigarlas)

| Idea | Motivo |
|---|---|
| Derivar ids por `timestamp` + `IdDeduper` (actual) | Múltiples implementaciones que deben coincidir; ya divergen y fallan ante colisiones/reintentos |
| Usar `SessionEntry.id` de Pi como id de streaming | `appendMessage` lo genera en `message_end` sin aceptar id externo (ni en `1.10.0`), demasiado tarde para `message_start` y UI optimista |
| `WeakMap<PiMessage, id>` desde `PiToAguiTranslator` hacia hook `message_end` | **Roto en Pi:** `message_start` de asistente recibe `{ ...partialMessage }` (clon ≠ `finalMessage`), `toolResult` se emite antes de crearse el objeto, y el hook corre antes que `session.subscribe` |
| Asociar mensajes encolados por **orden** (FIFO) o por **texto** | Ids rancios tras `clearQueue`/`abort` y ambigüedad con textos duplicados |
| **V1** (entrada `custom` antes de cada mensaje) | Duplica nodos, altera `parentId` (afecta `navigateTree`, `firstKeptEntryId`, compactación) y obliga a emparejar por adyacencia |
| **V2** (entrada `custom` después con `messageEntryId`) | Sin atomicidad ante crash; `entry_appended` no se emite para mensajes normales |
| **V3** (`appendLabelChange`) | Abusa de una primitiva de Pi con semántica de UI (`getTree()`, selector de fork) |
| Reutilizar `branchFromMessageId` al hacer Message Edit | Viola unicidad de PK a nivel de sesión/árbol (dos nodos con el mismo id en ramas distintas) |
| Generar ids persistentes en cliente (`userMessageId` en `sendPrompt`, `PendingMessage { id, text }` en `followUp`/`steer`) | Distribuye la generación de PKs por 5 orígenes, fuerza cambios en `PendingQueues`/RPCs/rutas y obliga a usar `peekQueuedMessages()` y limpiar ids rancios, cuando los mensajes encolados ni siquiera tienen render optimista en `agent.messages` |
| Enviar `clientId` en el protocolo para reconciliar el render optimista | Innecesario: `MESSAGES_SNAPSHOT` ya reemplaza `agent.messages` justo tras `RUN_STARTED` y el único mensaje optimista es siempre el último `user`; estabilizar su `key` de React es puramente local en `use-coding-agent.ts` |
