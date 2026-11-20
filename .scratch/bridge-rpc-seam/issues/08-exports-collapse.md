# 08: Colapso de los subpath exports de coding-agent

**What to build:** la superficie pública de `coding-agent` pasa de 40 subpath exports a los
subpaths que alguien consume realmente. Los consumidores externos actuales son 6, todos del
chatbot: `agui/event` (×3 archivos), `agui/pi-to-agui-translator`, `artifacts`,
`runtime/attached-files`, a los que la secuencia añade `./protocol` (ticket 04) y `./client`
(ticket 02). Los tests del propio worker importan por ruta relativa, no por exports, así que la
mayoría de los 40 no tiene ningún consumidor.

**Blocked by:** 02, 04 (la nueva superficie incluye `./client` y `./protocol`).

**Status:** ready-for-agent

- [ ] Inventario y confirmación: grep de todos los `from "coding-agent/…"` del workspace fuera
  del propio paquete (hoy: los 6 del chatbot, listados arriba; re-verificar al ejecutar). Es
  **gate obligatorio antes de eliminar nada** (decisión del operador, opción a).
- [ ] `package.json` de `coding-agent`: exports reducidos a la superficie real — propuesta:
  `./protocol`, `./client`, `./agui/event`, `./agui/pi-to-agui-translator`, `./artifacts`,
  `./runtime/attached-files` (~6-7). Los subpaths internos (`./session/*`, `./transports/*`,
  `./runtime/*` restantes, duplicados raíz `./event-log`, `./models`, …) se eliminan.
- [ ] Los imports internos del paquete y sus tests ya son relativos: sin cambios. Verificar que
  ninguna tooling (jiti de las extensiones, pi SDK `additionalExtensionPaths`) resuelva por
  subpath exports.
- [ ] Añadir un test/lint de frontera que falle si un consumidor externo importa un subpath no
  exportado (o simplemente confiar en que TypeScript lo impide tras el colapso — decidir y
  documentar en el PR).
- [ ] `pnpm verify:fast` y `pnpm build:verify` en verde (cambio de configuración de paquete:
  build:verify obligatorio).

## Comments

### 2026-11-20 — decisión del operador: opción (a)

Colapso completo 40 → ~7 en un PR. El inventario (primer checkbox) sigue siendo gate obligatorio
antes de eliminar nada; un subpath inesperado y trivial se migra en el mismo PR, y solo uno
genuinamente costoso se difiere como excepción explícita. Sin renombres cosméticos: los cuatro
subpaths sobrevivientes conservan sus nombres actuales.
