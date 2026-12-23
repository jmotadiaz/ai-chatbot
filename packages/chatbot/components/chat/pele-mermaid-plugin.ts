import { renderAsync, type RenderOptions } from "pele/lazy";
import type { DiagramPlugin } from "streamdown";

/**
 * Streamdown `DiagramPlugin` backed by Pele (`obsidianmd/pele`), replacing
 * `@streamdown/mermaid` (Mermaid.js + cytoscape/d3).
 *
 * Uses `pele/lazy` so diagram engines are code-split and loaded on demand.
 * Styling is driven by the `--pele-*` CSS custom properties in `app/globals.css`
 * so light and dark themes adapt immediately without re-rendering.
 */
export function createPeleMermaidPlugin(
  defaultOptions?: Omit<RenderOptions, "idPrefix">,
): DiagramPlugin {
  return {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid() {
      return {
        // Pele themes via CSS variables rather than imperative Mermaid.js config.
        initialize() {},
        async render(id, source) {
          const { svg } = await renderAsync(source, {
            responsive: true,
            links: false,
            images: false,
            ...defaultOptions,
            idPrefix: id,
          });
          return { svg };
        },
      };
    },
  };
}

export const peleMermaid = createPeleMermaidPlugin();
