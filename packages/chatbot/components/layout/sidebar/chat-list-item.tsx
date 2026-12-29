"use client";
import { XIcon, Pin } from "lucide-react";
import { useTransition } from "react";
import ChatLink from "@/components/chat/link";
import { ConfirmModal, useConfirmModal } from "@/components/ui/confirm-modal";
import { Item } from "@/components/ui/item";
import { deleteChat } from "@/lib/features/chat/actions";

interface ChatListItemProps {
  id: string;
  title?: string | null;
  pinned?: boolean;
  active?: boolean;
}

export const ChatListItem: React.FC<ChatListItemProps> = ({
  id,
  title,
  pinned,
  active,
}) => {
  const [isPending, startTransition] = useTransition();
  const { openModal, modalProps } = useConfirmModal();
  const name = title || "Untitled Chat";
  return (
    <>
      <Item className="h-9 py-0 pr-1" loading={isPending} active={active}>
        <ChatLink
          href={`/chat/${id}`}
          title={name}
          className="flex h-9 min-w-0 flex-1 items-center"
        >
          {pinned && (
            <Pin className="mr-2 size-3 shrink-0 fill-muted-foreground text-muted-foreground" />
          )}
          <span className="truncate">{name}</span>
        </ChatLink>
        <button
          type="button"
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-border hover:text-foreground focus-visible:opacity-100 group-hover/item:opacity-100 pointer-coarse:opacity-100"
          aria-label="Delete chat"
          title="Delete chat"
          onClick={openModal}
        >
          <XIcon className="size-4" />
        </button>
      </Item>
      <ConfirmModal
        {...modalProps()}
        title="Delete Chat?"
        message={`Are you sure you want to delete the chat "${name}"? This action cannot be undone.`}
        onConfirm={() => {
          startTransition(async () => {
            await deleteChat(id);
          });
        }}
      />
    </>
  );
};
