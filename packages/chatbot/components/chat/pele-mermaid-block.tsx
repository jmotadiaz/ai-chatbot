"use client";

import {
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  Download,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { enableZoom, renderAsync, type Zoom } from "pele/lazy";
import { StreamdownContext, type ControlsConfig } from "streamdown";
import { cn } from "@/lib/utils/helpers";

const MERMAID_CLASS_RE = /(?:^|\s)language-mermaid(?:\s|$)/;
const ZOOM_BUTTON_FACTOR = 1.25;

const PELE_EXPORT_VARS = [
  "--pele-bg",
  "--pele-fg",
  "--pele-muted",
  "--pele-line",
  "--pele-surface",
  "--pele-surface-alt",
  "--pele-border",
  "--pele-accent",
  "--pele-critical",
  "--pele-error",
  "--pele-font",
  "--pele-font-mono",
  "--pele-radius",
  "--pele-series-1",
  "--pele-series-2",
  "--pele-series-3",
  "--pele-series-4",
  "--pele-series-5",
  "--pele-series-6",
  "--pele-series-7",
  "--pele-series-8",
] as const;

interface ResolvedMermaidControls {
  download: boolean;
  copy: boolean;
  fullscreen: boolean;
  panZoom: boolean;
}

function resolveMermaidControls(
  controls: ControlsConfig | undefined,
): ResolvedMermaidControls {
  if (controls === false) {
    return { download: false, copy: false, fullscreen: false, panZoom: false };
  }
  if (controls === true || controls === undefined) {
    return { download: true, copy: true, fullscreen: true, panZoom: true };
  }
  const mermaid = controls.mermaid;
  if (mermaid === false) {
    return { download: false, copy: false, fullscreen: false, panZoom: false };
  }
  if (mermaid === true || mermaid === undefined) {
    return { download: true, copy: true, fullscreen: true, panZoom: true };
  }
  return {
    download: mermaid.download !== false,
    copy: mermaid.copy !== false,
    fullscreen: mermaid.fullscreen !== false,
    panZoom: mermaid.panZoom !== false,
  };
}

function textFromChildren(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    return node.map((child) => textFromChildren(child)).join("");
  }
  return "";
}

function triggerDownload(
  filename: string,
  content: BlobPart,
  mimeType: string,
): void {
  const blob =
    content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/**
 * Inline the active `--pele-*` custom properties so standalone `.svg` and
 * rasterized `.png` downloads preserve the current light/dark theme.
 */
function inlineActiveTheme(
  svg: string,
  sourceElement: HTMLElement | null,
): { svg: string; background: string } {
  if (!sourceElement || typeof window === "undefined") {
    return { svg, background: "#ffffff" };
  }
  const computed = window.getComputedStyle(sourceElement);
  const declarations: string[] = [];
  for (const name of PELE_EXPORT_VARS) {
    const value = computed.getPropertyValue(name).trim();
    if (value) declarations.push(`${name}:${value}`);
  }
  const background = computed.getPropertyValue("--pele-bg").trim() || "#ffffff";
  if (declarations.length === 0) return { svg, background };

  const openTagEnd = svg.indexOf(">");
  if (openTagEnd === -1) return { svg, background };

  const styleBlock = `<style>svg.pele{${declarations.join(";")}}</style>`;
  return {
    svg: `${svg.slice(0, openTagEnd + 1)}${styleBlock}${svg.slice(openTagEnd + 1)}`,
    background,
  };
}

function svgToPngBlob(svg: string, background: string): Promise<Blob> {
  const scale = 3;
  return new Promise((resolve, reject) => {
    const encoded = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      const width = Math.max(1, image.width) * scale;
      const height = Math.max(1, image.height) * scale;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) {
        reject(new Error("Failed to create 2D canvas context for PNG export"));
        return;
      }
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error("Failed to create PNG blob"));
          return;
        }
        resolve(blob);
      }, "image/png");
    };
    image.onerror = () => reject(new Error("Failed to load SVG image"));
    image.src = encoded;
  });
}

interface PeleViewportProps {
  svg: string;
  showZoomControls: boolean;
  fullscreen?: boolean;
  maxScale: number;
  className?: string;
  viewportRef?: MutableRefObject<HTMLDivElement | null>;
}

const PeleZoomViewport: React.FC<PeleViewportProps> = ({
  svg,
  showZoomControls,
  fullscreen = false,
  maxScale,
  className,
  viewportRef,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef<Zoom | null>(null);

  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el;
      if (viewportRef) viewportRef.current = el;
    },
    [viewportRef],
  );

  // Manage SVG DOM + Pele's vector zoom controller imperatively so unrelated
  // React re-renders (dropdowns, copy state, fullscreen toggle) never wipe the
  // SVG or reset the user's current pan/zoom transform.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = svg;
    const zoom = enableZoom(container, {
      always: true,
      maxScale,
      controls: false,
    });
    zoomRef.current = zoom;

    return () => {
      zoom.destroy();
      zoomRef.current = null;
    };
  }, [svg, maxScale]);

  return (
    <div
      className={cn(
        "relative flex flex-col",
        fullscreen ? "size-full" : "min-h-28 w-full",
        className,
      )}
      data-streamdown="mermaid"
      onClick={(event) => {
        // Keep diagram interactions from bubbling into outer Response Comment
        // block anchors; users can comment via the block marker button or by
        // double-clicking the block frame outside the diagram viewport.
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        // Double-click inside the viewport zooms the SVG via Pele enableZoom
        // and must not trigger the outer block's double-click comment composer.
        event.stopPropagation();
      }}
    >
      {showZoomControls ? (
        <div
          className={cn(
            "absolute z-10 flex flex-col gap-1 rounded-md border border-border bg-background/90 p-1 shadow-sm backdrop-blur-sm",
            fullscreen ? "bottom-4 left-4" : "bottom-2 left-2",
          )}
        >
          <button
            type="button"
            title="Zoom in"
            aria-label="Zoom in"
            className="flex items-center justify-center rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => zoomRef.current?.zoomBy(ZOOM_BUTTON_FACTOR)}
          >
            <ZoomIn size={16} />
          </button>
          <button
            type="button"
            title="Zoom out"
            aria-label="Zoom out"
            className="flex items-center justify-center rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => zoomRef.current?.zoomBy(1 / ZOOM_BUTTON_FACTOR)}
          >
            <ZoomOut size={16} />
          </button>
          <button
            type="button"
            title="Reset zoom and pan"
            aria-label="Reset zoom and pan"
            className="flex items-center justify-center rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => zoomRef.current?.reset()}
          >
            <RotateCcw size={16} />
          </button>
        </div>
      ) : null}
      <div
        ref={setRef}
        role="img"
        aria-label="Mermaid chart"
        className={cn(
          "flex flex-1 items-center justify-center overflow-hidden",
          fullscreen ? "size-full touch-none p-6" : "my-4 w-full touch-pan-y",
        )}
      />
    </div>
  );
};

export interface PeleMermaidBlockProps {
  chart: string;
  className?: string;
}

export const PeleMermaidBlock: React.FC<PeleMermaidBlockProps> = ({
  chart,
  className,
}) => {
  const reactId = useId();
  const idPrefix = useMemo(
    () => `pele-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [reactId],
  );
  const { isAnimating, controls } = useContext(StreamdownContext);
  const resolvedControls = useMemo(
    () => resolveMermaidControls(controls),
    [controls],
  );

  const [svg, setSvg] = useState("");
  const [lastValidSvg, setLastValidSvg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const downloadMenuRef = useRef<HTMLDivElement | null>(null);
  const inlineViewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const trimmed = chart.trim();
    if (!trimmed) return;

    let cancelled = false;
    setError(null);
    setIsLoading(true);

    renderAsync(trimmed, {
      responsive: true,
      links: false,
      images: false,
      idPrefix,
    })
      .then((result) => {
        if (cancelled) return;
        setSvg(result.svg);
        setLastValidSvg(result.svg);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : "Failed to render Mermaid chart",
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [chart, idPrefix]);

  useEffect(() => {
    if (!isDownloadOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        downloadMenuRef.current &&
        !event.composedPath().includes(downloadMenuRef.current)
      ) {
        setIsDownloadOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [isDownloadOpen]);

  useEffect(() => {
    if (!isFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setIsFullscreen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [isFullscreen]);

  const handleCopy = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(chart);
      setIsCopied(true);
      window.setTimeout(() => setIsCopied(false), 2000);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }, [chart]);

  const displaySvg = svg || lastValidSvg;

  const handleDownload = useCallback(
    async (format: "svg" | "png" | "mmd") => {
      setIsDownloadOpen(false);
      if (format === "mmd") {
        triggerDownload("diagram.mmd", chart, "text/plain");
        return;
      }
      if (!displaySvg) return;
      const themed = inlineActiveTheme(displaySvg, inlineViewportRef.current);
      if (format === "svg") {
        triggerDownload("diagram.svg", themed.svg, "image/svg+xml");
        return;
      }
      try {
        const blob = await svgToPngBlob(themed.svg, themed.background);
        triggerDownload("diagram.png", blob, "image/png");
      } catch {
        // Ignore export failures if canvas serialization is unavailable.
      }
    },
    [chart, displaySvg],
  );

  const showHeader =
    resolvedControls.download ||
    resolvedControls.copy ||
    resolvedControls.fullscreen;

  return (
    <div
      className={cn(
        "group relative my-4 h-auto rounded-xl border border-border p-4",
        className,
      )}
      data-streamdown="mermaid-block"
    >
      {showHeader ? (
        <div className="flex items-center justify-end gap-2">
          {resolvedControls.download ? (
            <div className="relative" ref={downloadMenuRef}>
              <button
                type="button"
                title="Download diagram"
                aria-label="Download diagram"
                disabled={isAnimating}
                className="cursor-pointer p-1 text-muted-foreground transition-all hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => setIsDownloadOpen((open) => !open)}
              >
                <Download size={14} />
              </button>
              {isDownloadOpen ? (
                <div className="absolute right-0 top-full z-20 mt-1 min-w-28 rounded-md border border-border bg-popover shadow-lg">
                  {(["svg", "png", "mmd"] as const).map((format) => (
                    <button
                      key={format}
                      type="button"
                      className="w-full cursor-pointer px-3 py-1.5 text-left text-sm text-popover-foreground transition-colors hover:bg-muted"
                      onClick={() => void handleDownload(format)}
                    >
                      {format.toUpperCase()}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          {resolvedControls.copy ? (
            <button
              type="button"
              title="Copy Code"
              aria-label="Copy Code"
              disabled={isAnimating}
              className="cursor-pointer p-1 text-muted-foreground transition-all hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => void handleCopy()}
            >
              {isCopied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          ) : null}
          {resolvedControls.fullscreen ? (
            <button
              type="button"
              title="View fullscreen"
              aria-label="View fullscreen"
              disabled={isAnimating || !displaySvg}
              className="cursor-pointer p-1 text-muted-foreground transition-all hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => setIsFullscreen(true)}
            >
              <Maximize2 size={14} />
            </button>
          ) : null}
        </div>
      ) : null}

      {displaySvg ? (
        <PeleZoomViewport
          svg={displaySvg}
          showZoomControls={resolvedControls.panZoom}
          maxScale={4}
          viewportRef={inlineViewportRef}
        />
      ) : error ? (
        <div className="my-2 rounded-lg border border-destructive/30 bg-destructive/10 p-4">
          <p className="font-mono text-sm text-destructive">
            Mermaid Error: {error}
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer text-xs text-destructive/80">
              Show Code
            </summary>
            <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-xs text-foreground">
              {chart}
            </pre>
          </details>
        </div>
      ) : isLoading ? (
        <div className="my-4 flex min-h-28 items-center justify-center p-4">
          <div className="flex items-center space-x-2 text-muted-foreground">
            <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-current" />
            <span className="text-sm">Loading diagram...</span>
          </div>
        </div>
      ) : (
        <div className="my-4 min-h-28" />
      )}

      {isFullscreen && displaySvg && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Mermaid diagram fullscreen"
              className="fixed inset-0 z-50 flex items-center justify-center bg-background/95 backdrop-blur-sm"
              onClick={() => setIsFullscreen(false)}
            >
              <button
                type="button"
                title="Exit fullscreen"
                aria-label="Exit fullscreen"
                className="absolute right-4 top-4 z-20 rounded-md p-2 text-muted-foreground transition-all hover:bg-muted hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  setIsFullscreen(false);
                }}
              >
                <X size={20} />
              </button>
              <div className="size-full">
                <PeleZoomViewport
                  svg={displaySvg}
                  showZoomControls={resolvedControls.panZoom}
                  fullscreen
                  maxScale={6}
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
};

interface CodeChildProps {
  className?: string;
  children?: ReactNode;
}

/**
 * Custom Streamdown `pre` renderer: intercepts fenced `mermaid` blocks to mount
 * `PeleMermaidBlock` (with native multi-touch pinch-to-zoom and vector viewBox
 * zoom via Pele's `enableZoom`), and passes every other fenced code block
 * straight through to Streamdown's default `MarkdownCode` (`@streamdown/code`).
 */
export const MermaidPre: React.FC<ComponentPropsWithoutRef<"pre">> = ({
  children,
}) => {
  if (isValidElement<CodeChildProps>(children)) {
    const { className, children: codeChildren } = children.props;
    if (className && MERMAID_CLASS_RE.test(className)) {
      return <PeleMermaidBlock chart={textFromChildren(codeChildren)} />;
    }
  }
  return children;
};
