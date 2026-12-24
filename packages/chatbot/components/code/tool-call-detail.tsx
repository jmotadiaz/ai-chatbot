"use client";

import { useState, useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { HighlightedCode } from "./highlighted-code";
import { useFileBrowserIds } from "./file-browser/file-browser-provider";
import { SubagentToolLink } from "./subagent-tool-link";
import type { ToolCallGroup as Group } from "@/lib/features/code/types";

const MAX_LINES = 10;
const MAX_CHARS = 800;

interface ClampedContent {
  content: string;
  language: string;
  isLong: boolean;
}

function clampContent(
  info: { content: string; language: string },
  expanded: boolean,
): ClampedContent {
  const { content, language } = info;
  const lines = content.split("\n");
  const isLong = lines.length > MAX_LINES || content.length > MAX_CHARS;
  if (!isLong || expanded) {
    return { content, language, isLong };
  }
  const byLines = lines.slice(0, MAX_LINES).join("\n");
  const visible =
    byLines.length > MAX_CHARS ? byLines.slice(0, MAX_CHARS) : byLines;
  return { content: visible, language, isLong };
}

function prettyArgs(args: string): { content: string; language: string } {
  if (!args || args.trim() === "" || args.trim() === "{}") {
    return { content: "(no parameters)", language: "plaintext" };
  }
  try {
    const parsed = JSON.parse(args);
    return { content: JSON.stringify(parsed, null, 2), language: "json" };
  } catch {
    return { content: args, language: "plaintext" };
  }
}

function detectResult(result: string): { content: string; language: string } {
  const trimmed = result.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      const parsed = JSON.parse(result);
      if (typeof parsed === "object" && parsed !== null) {
        return { content: JSON.stringify(parsed, null, 2), language: "json" };
      }
    } catch {
      // fall through
    }
  }
  return { content: result, language: "plaintext" };
}

export interface ToolCallDetailProps {
  group: Group;
}

export const ToolCallDetail: React.FC<ToolCallDetailProps> = ({ group }) => {
  const [argsExpanded, setArgsExpanded] = useState(false);
  const [resultExpanded, setResultExpanded] = useState(false);
  const fileBrowserIds = useFileBrowserIds();

  const argsInfo = useMemo(
    () => clampContent(prettyArgs(group.args), argsExpanded),
    [group.args, argsExpanded],
  );

  const resultInfo = useMemo(() => {
    if (group.result === undefined) return null;
    return clampContent(detectResult(group.result), resultExpanded);
  }, [group.result, resultExpanded]);

  const isError = group.status === "error";

  return (
    <div className="ml-2 pl-4 my-2 border-l-2 border-zinc-300 dark:border-zinc-600 flex flex-col gap-4">
      <div>
        <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase mb-1.5">
          Parameters
        </div>
        <div className="rounded-lg border border-border bg-muted/20 overflow-hidden">
          {argsInfo.content === "(no parameters)" ? (
            <pre className="p-3 text-xs font-mono text-muted-foreground">(no parameters)</pre>
          ) : (
            <HighlightedCode content={argsInfo.content} language={argsInfo.language} />
          )}
          {argsInfo.isLong && (
            <button
              type="button"
              aria-expanded={argsExpanded}
              onClick={() => setArgsExpanded((v) => !v)}
              className="flex w-full items-center justify-center gap-1 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 border-t border-border cursor-pointer"
            >
              {argsExpanded ? "Show less" : "Show more"}
              <ChevronDown
                className={`size-3.5 transition-transform ${argsExpanded ? "rotate-180" : ""}`}
              />
            </button>
          )}
        </div>
      </div>

      {group.name === "subagent" && fileBrowserIds && (
        <SubagentToolLink
          project={fileBrowserIds.project}
          parentSessionId={fileBrowserIds.sessionId}
          toolCallId={group.id}
        />
      )}

      {resultInfo && (
        <div>
          <div className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase mb-1.5">
            Result
          </div>
          <div className="rounded-lg border border-border bg-muted/20 overflow-hidden">
            {isError ? (
              <pre className="p-3 text-xs font-mono whitespace-pre-wrap overflow-x-auto text-red-600 dark:text-red-400">
                {resultInfo.content}
              </pre>
            ) : (
              <HighlightedCode content={resultInfo.content} language={resultInfo.language} />
            )}
            {resultInfo.isLong && (
              <button
                type="button"
                aria-expanded={resultExpanded}
                onClick={() => setResultExpanded((v) => !v)}
                className="flex w-full items-center justify-center gap-1 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 border-t border-border cursor-pointer"
              >
                {resultExpanded ? "Show less" : "Show more"}
                <ChevronDown
                  className={`size-3.5 transition-transform ${resultExpanded ? "rotate-180" : ""}`}
                />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
