import type { ClassValue } from "clsx";
import { MessageCircleDashed, Plus } from "lucide-react";
import { cn } from "@/lib/utils/helpers";
import { type Chat } from "@/lib/features/chat/types";
import { ChatListItem } from "@/components/layout/sidebar/chat-list-item";
import { SidebarSectionTitle } from "@/components/layout/sidebar/section-title";
import { SidebarRowsLoading } from "@/components/layout/sidebar/rows-loading";
import { buttonVariants } from "@/components/ui/button";
import ChatLink from "@/components/chat/link";
import { NewChatLink } from "@/components/chat/new";

const ACTION_CLASS = cn(
  buttonVariants({ variant: "icon", size: "icon" }),
  "size-7",
);

export interface ChatListProps {
  chats: Chat[];
  className?: ClassValue;
  chatId?: string | null | undefined;
}

/**
 * The chats of a single list. Used by the root "Chats" section and by each
 * expanded project, so it renders no header: the section header belongs to
 * `ChatsSection` alone.
 */
export const ChatList: React.FC<ChatListProps> = ({
  chats,
  className,
  chatId,
}) => {
  if (!chats.length) return null;

  return (
    <div
      className={cn(className)}
      role="list"
      aria-label="Chat history"
    >
      {chats.map((chat) => (
        <ChatListItem
          key={chat.id}
          id={chat.id}
          title={chat.title}
          pinned={chat.pinned}
          active={chat.id === chatId}
        />
      ))}
    </div>
  );
};

export type ChatsSectionProps = ChatListProps;

/**
 * Root "Chats" section: header with the two global new-chat actions, the
 * latest chats, and the way into the full history. The header renders even
 * when the user has no root chats, so the actions stay reachable. The actions
 * are always global (they never follow the current context), which is why they
 * live here and not in the project lists.
 */
export const ChatsSection: React.FC<ChatsSectionProps> = ({
  chats,
  className,
  chatId,
}) => {
  return (
    <div className={cn("mt-5", className)}>
      <SidebarSectionTitle
        data-testid="chats-section-header"
        actions={
          <>
            <NewChatLink
              temporary
              label="New temporary chat"
              className={ACTION_CLASS}
            >
              <MessageCircleDashed className="size-4" />
            </NewChatLink>
            <NewChatLink label="New chat" className={ACTION_CLASS}>
              <Plus className="size-4" />
            </NewChatLink>
          </>
        }
      >
        Chats
      </SidebarSectionTitle>
      {chats.length ? (
        <>
          <ChatList chats={chats} chatId={chatId} />
          <ChatLink
            href="/chat/history"
            className="flex h-9 items-center rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:bg-secondary-accent hover:text-foreground"
          >
            See all
          </ChatLink>
        </>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground">No chats yet</p>
      )}
    </div>
  );
};

export const ChatsSectionLoading: React.FC<{ className?: ClassValue }> = ({
  className,
}) => {
  return (
    <div className={cn("mt-5", className)}>
      <SidebarSectionTitle>Chats</SidebarSectionTitle>
      <SidebarRowsLoading />
    </div>
  );
};
