"use client";

import React, { memo } from "react";
import Link from "next/link";
import { Trash2, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmModal, useConfirmModal } from "@/components/ui/confirm-modal";
import { Chat } from "@/lib/features/chat/types";
import { cn } from "@/lib/utils/helpers";

interface ChatHistoryItemProps {
  chat: Chat;
  onDelete: (id: string) => void;
  isDeleting: boolean;
  onTogglePin: (id: string) => void;
  isPinning: boolean;
}

export const ChatHistoryItem: React.FC<ChatHistoryItemProps> = memo(
  ({ chat, onDelete, isDeleting, onTogglePin, isPinning }) => {
    const { openModal, modalProps } = useConfirmModal();

    return (
      <>
        <li
          className={cn(
            "flex items-center pr-1.5 transition-colors hover:bg-secondary"
          )}
        >
          <Link
            href={`/chat/${chat.id}`}
            className="flex h-11 min-w-0 flex-1 items-center px-3.5 text-sm"
          >
            <span className="truncate">{chat.title}</span>
          </Link>
          <div className="flex items-center">
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                "h-8 w-8 transition-colors",
                chat.pinned ? "text-foreground" : "text-muted-foreground"
              )}
              onClick={() => onTogglePin(chat.id)}
              disabled={isPinning}
              aria-label={chat.pinned ? "Unpin chat" : "Pin chat"}
            >
              <Pin className={cn("size-4", chat.pinned && "fill-primary")} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              onClick={openModal}
              disabled={isDeleting}
              aria-label={`Delete chat ${chat.title}`}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </li>
        <ConfirmModal
          {...modalProps()}
          onConfirm={() => onDelete(chat.id)}
          isLoading={isDeleting}
          title="Delete Chat?"
          message={`Are you sure you want to delete the chat "${chat.title}"? This action cannot be undone.`}
        />
      </>
    );
  }
);

ChatHistoryItem.displayName = "ChatHistoryItem";
