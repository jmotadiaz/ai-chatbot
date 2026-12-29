"use client";

import * as React from "react";
import { useState, useCallback } from "react";
import { ToolCallDetail } from "./tool-call-detail";
import { toolIcon } from "./tool-icon";
import { Shimmer } from "@/components/ui/shimmer";
import { toolDisplayName } from "@/lib/features/code/tool-presentation";
import type { ToolCallGroup as Group } from "@/lib/features/code/types";
import { cn } from "@/lib/utils/helpers";

export interface ToolCallGroupProps { group: Group }

export const ToolCallGroup = React.memo<ToolCallGroupProps>(
  ({ group }) => {
    const [open, setOpen] = useState(false);
    const toggle = useCallback(() => setOpen((v) => !v), []);
    const Icon = toolIcon(group.name);
    const displayName = toolDisplayName(group.name);
    const isRunning = group.status === "running";
    const isError = group.status === "error";

    const rowColor = isError
      ? "text-red-600 dark:text-red-400"
      : "text-muted-foreground";

    return (
      <div data-testid="tool-call-group" data-tool={group.name} data-status={group.status} className="max-w-full">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`tool-detail-${group.id}`}
          onClick={toggle}
          className={cn(
            "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            rowColor
          )}
        >
          <Icon className={cn("size-4 shrink-0", rowColor)} />
          {isRunning ? (
            <Shimmer as="span" className="inline-flex items-center gap-1.5 min-w-0" textLength={displayName.length + group.summary.length}>
              <span className="shrink-0">{displayName}</span>
              <span title={group.summaryTitle ?? group.summary} className="truncate min-w-0 font-mono text-[13px]">{group.summary}</span>
            </Shimmer>
          ) : (
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <span className="shrink-0">{displayName}</span>
              <span title={group.summaryTitle ?? group.summary} className="truncate min-w-0 font-mono text-[13px]">{group.summary}</span>
            </span>
          )}
        </button>
        {open && (
          <div id={`tool-detail-${group.id}`}>
            <ToolCallDetail group={group} />
          </div>
        )}
      </div>
    );
  },
  (prev, next) => {
    const p = prev.group, n = next.group;
    return (
      p.id === n.id && p.name === n.name && p.status === n.status &&
      p.result === n.result && p.startedAt === n.startedAt &&
      p.finishedAt === n.finishedAt && p.summary === n.summary &&
      p.summaryTitle === n.summaryTitle && p.args === n.args
    );
  }
);

ToolCallGroup.displayName = "ToolCallGroup";
