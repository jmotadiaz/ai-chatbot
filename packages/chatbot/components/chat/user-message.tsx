"use client";

import { motion } from "motion/react";
import { MessageSquare, Pencil } from "lucide-react";
import React, { useState } from "react";
import { useCollapse } from "react-collapsed";
import { buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-block";
import { FileThumbnail } from "@/components/chat/attachments/thumbnail";
import type { FilePart } from "@/lib/features/attachment/types";
import { cn } from "@/lib/utils/helpers";
import { SkillChip } from "@/components/code/skill-chip";

export interface UserMessageProps {
  text: string;
  files?: FilePart[];
  messageId?: string;
  className?: string;
  skills?: string[];
  /**
   * Message Edit (ADR 0015): renders the pencil next to the copy button and
   * hands the message back to the composer. Only the Coding Agent UI passes it.
   */
  onEdit?: () => void;
  /**
   * Comment Threads attached to a prompt-less send: renders the compact header
   * instead of an empty bubble so the message keeps its Edit action and scroll
   * anchor (`data-role="user"`).
   */
  commentCount?: number;
}

const ACTION_CLASS = cn(
  buttonVariants({ variant: "icon", size: "icon" }),
  "size-7",
);

export const UserMessage: React.FC<UserMessageProps> = ({
  text,
  files = [],
  messageId = "user-message",
  className,
  skills = [],
  onEdit,
  commentCount = 0,
}) => {
  const trimmedText = text.trim();
  const isLongMessage = text.length > 350;
  const [isCollapseTransitionEnd, setIsCollapseTransitionEnd] = useState(true);
  const { getCollapseProps, getToggleProps, isExpanded } = useCollapse({
    collapsedHeight: 16 * 1.5 * 3,
    defaultExpanded: !isLongMessage,
    onTransitionStateChange: (state) => {
      setIsCollapseTransitionEnd(state === "collapseEnd");
    },
  });

  if (!trimmedText && files.length === 0 && skills.length === 0) {
    if (commentCount <= 0) return null;
    return (
      <div
        data-testid="user-comment-compact-header"
        className={cn("group/message mb-4 pt-6", className)}
      >
        <div className="ml-auto flex w-fit max-w-[92%] items-center gap-2 lg:max-w-[85%]">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-1 text-[13px] font-medium text-muted-foreground">
            <MessageSquare
              size={14}
              aria-hidden="true"
              className="text-blue-700 dark:text-blue-300"
            />
            {commentCount} comment{commentCount === 1 ? "" : "s"}
          </span>
          {onEdit && (
            <div className="flex items-center opacity-75 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <button
                type="button"
                onClick={onEdit}
                aria-label="Edit message"
                title="Edit (rewinds the session to this message)"
                data-testid="edit-user-message"
                className={ACTION_CLASS}
              >
                <Pencil className="size-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const showsFullText = !isLongMessage || isExpanded;

  return (
    <div className={cn("group/message mb-4 pt-6", className)}>
      <div className="ml-auto flex w-fit max-w-[92%] flex-col items-end gap-2 lg:max-w-[85%]">
        {files.length > 0 && (
          <div className="flex max-w-full gap-3 overflow-x-auto scrollbar-none">
            {files.map((file, index) => (
              <FileThumbnail key={`${messageId}-file-${index}`} file={file} />
            ))}
          </div>
        )}
        {(trimmedText || skills.length > 0) && (
          <div className="max-w-full">
            <div className="flex flex-col rounded-2xl rounded-tr-sm bg-secondary px-4 py-2.5">
              {skills.length > 0 && (
                <div className={cn("flex flex-wrap gap-1.5", trimmedText && "mb-2")}>
                  {skills.map((skill) => (
                    <SkillChip key={skill} name={skill} />
                  ))}
                </div>
              )}
              {trimmedText && (
                <motion.div
                  initial={{ y: 5, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                >
                  <div
                    className={cn("min-w-0 wrap-anywhere", {
                      "whitespace-pre-line": showsFullText,
                      "line-clamp-3 ![display:-webkit-box]":
                        !isExpanded && isCollapseTransitionEnd,
                    })}
                    {...getCollapseProps()}
                  >
                    {text}
                  </div>
                </motion.div>
              )}
              {isLongMessage && (
                <button
                  {...getToggleProps()}
                  className="mt-1.5 cursor-pointer self-start text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  Show {isExpanded ? "less" : "more"}
                </button>
              )}
            </div>
            <div className="mt-1 flex justify-end opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              {onEdit && (
                <button
                  type="button"
                  onClick={onEdit}
                  aria-label="Edit message"
                  title="Edit (rewinds the session to this message)"
                  data-testid="edit-user-message"
                  className={ACTION_CLASS}
                >
                  <Pencil className="size-3.5" />
                </button>
              )}
              <CopyButton
                text={[
                  skills.map((skill) => `/skill:${skill}`).join(" "),
                  text,
                ]
                  .filter(Boolean)
                  .join("\n\n")}
                label="Copy message"
                className={cn(ACTION_CLASS, "[&_svg]:size-3.5")}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
