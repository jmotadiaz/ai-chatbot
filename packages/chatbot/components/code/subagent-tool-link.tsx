"use client";

import * as React from "react";
import Link from "next/link";
import { Bot, ArrowRight } from "lucide-react";

export interface SubagentToolLinkProps {
  project: string;
  parentSessionId: string;
  toolCallId: string;
}

/**
 * Resolves the `toolCallId → subSessionId` mapping through the parent-guarded
 * BFF route (spec D4) and links to the dedicated read-only sub-session view.
 * Renders nothing while loading or when the lookup fails (e.g. a tool call
 * that never created a session).
 */
export const SubagentToolLink: React.FC<SubagentToolLinkProps> = ({
  project,
  parentSessionId,
  toolCallId,
}) => {
  const [ids, setIds] = React.useState<
    { subSessionId: string } | "error" | null
  >(null);

  React.useEffect(() => {
    let cancelled = false;
    const resolve = async () => {
      try {
        const response = await fetch(
          `/api/agent/code/sessions/${encodeURIComponent(parentSessionId)}/subagent?toolCallId=${encodeURIComponent(toolCallId)}`,
        );
        if (!response.ok) {
          if (!cancelled) setIds("error");
          return;
        }
        const data = (await response.json()) as { subSessionId?: unknown };
        if (cancelled) return;
        setIds(
          typeof data.subSessionId === "string"
            ? { subSessionId: data.subSessionId }
            : "error",
        );
      } catch {
        if (!cancelled) setIds("error");
      }
    };
    void resolve();
    return () => {
      cancelled = true;
    };
  }, [parentSessionId, toolCallId]);

  if (!ids || ids === "error") return null;

  return (
    <div className="border-t border-border">
      <Link
        href={`/agent/code/${project}/${parentSessionId}/subagent/${ids.subSessionId}`}
        className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-secondary"
      >
        <Bot className="size-4 text-muted-foreground" />
        <span className="flex-1">View subagent session</span>
        <ArrowRight className="size-4 text-muted-foreground" />
      </Link>
    </div>
  );
};
