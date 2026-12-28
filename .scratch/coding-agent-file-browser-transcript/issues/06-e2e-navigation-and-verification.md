# 06: Test E2E de navegación nativa del File Browser y verificación integral

**What to build:** cubrir con Playwright en el Test Environment el flujo completo de navegación con URL pura (carpetas, archivos, scopes, Atrás/Adelante, recarga de deep link y supervivencia de comentarios pendientes) y ejecutar la verificación completa del monorepo.

- [x] Nueva spec Playwright `packages/chatbot/tests/e2e/agent-code/file-browser-navigation.spec.ts`:
      - Navegar desde el chat al File Browser (`/files`), entrar en una carpeta, abrir un archivo,
        cambiar de scope y volver atrás internamente verificando `page.url()` en cada paso.
      - Pulsar **Atrás** (`page.goBack()`) y **Adelante** (`page.goForward()`) del navegador y
        verificar que la vista refleja exactamente la URL en cada paso.
      - Recargar un deep link (`page.reload()`) y verificar que reproduce la misma ubicación desde
        el primer render SSR.
      - Crear un comentario pendiente en un archivo, navegar por carpetas/archivos/Atrás/Adelante
        y volver al chat comprobando que el comentario sobrevive sin parpadeo ni pérdida y aparece
        en `PendingCommentsBar`.
- [x] Comprobación de invariantes de limpieza en `packages/chatbot`:
      - Cero referencias a `FileBrowserProvider`, `createFileBrowserStore`, `useFileBrowser`,
        `useFileBrowserIds`, `applyLocation`, `DeepLinkSync`.
      - Cero `MutationObserver` para anclar líneas de código en el Markdown del Coding Agent.
      - Cero imports desde `components/` dentro de `packages/chatbot/lib/`.
- [x] Ejecutar `pnpm verify:full` (lint, typecheck, unit, infra, bundle verification y Playwright
      E2E, incluidos `message-edit-rejected.spec.ts`, `reconnect.spec.ts`,
      `worker-restart.spec.ts` y la nueva `file-browser-navigation.spec.ts`).

**Blocked by:** 01, 03, 04, 05

**Status:** cerrado

## Comments

- E2E spec authored (`file-browser-navigation.spec.ts` + `openNewSession` helper made
  project-aware for isolated fixture projects) and invariant checks run clean. The
  `pnpm verify:full` checkbox stays unchecked on purpose: the orchestrator runs the full
  serialized verification in the Test Environment after merging.
- Orchestrator ran `pnpm verify:full` on the integrated branch with `EXIT=0`: all unit, infra,
  `build:verify`, bundle check and 55 Playwright tests (including `file-browser-navigation.spec.ts`)
  passed.
