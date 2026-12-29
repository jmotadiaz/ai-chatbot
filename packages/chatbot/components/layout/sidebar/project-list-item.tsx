"use client";

import {
  ChevronRight,
  MessageCircle,
  MessageCircleDashed,
  Pencil,
  Trash,
} from "lucide-react";
import { useCollapse } from "react-collapsed";
import { startTransition, useState } from "react";
import { cn } from "@/lib/utils/helpers";
import ChatLink from "@/components/chat/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Item } from "@/components/ui/item";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { deleteProject } from "@/lib/features/project/actions";
import { NewChatLink } from "@/components/chat/new";

const ACTION_CLASS = cn(
  buttonVariants({ variant: "icon", size: "icon" }),
  "size-8",
);

export interface ProjectListItemProps {
  id: string;
  currentProjectId?: string | null | undefined;
  name: string;
  chatList: React.ReactNode;
}

export const ProjectListItem: React.FC<ProjectListItemProps> = ({
  id,
  name,
  chatList,
  currentProjectId,
}) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const { getCollapseProps, getToggleProps, isExpanded } = useCollapse({
    defaultExpanded: id === currentProjectId,
  });
  return (
    <div>
      <Item
        className="cursor-pointer"
        aria-label={name}
        data-testid="project-item-toggle"
        {...getToggleProps()}
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
            isExpanded && "rotate-90",
          )}
        />
        <div className="min-w-0 flex-1 truncate">{name}</div>
      </Item>
      <div {...getCollapseProps()}>
        <div className="flex flex-col pb-1 pl-6">
          <div className="flex gap-1 px-1 py-0.5">
            <NewChatLink
              projectId={id}
              label="New chat"
              className={ACTION_CLASS}
            >
              <MessageCircle className="size-4" />
            </NewChatLink>
            <NewChatLink
              projectId={id}
              temporary
              label="New temporary chat"
              className={ACTION_CLASS}
            >
              <MessageCircleDashed className="size-4" />
            </NewChatLink>
            <ChatLink
              href={`/project/${id}/edit`}
              aria-label="Edit project"
              title="Edit project"
              className={ACTION_CLASS}
            >
              <Pencil className="size-4" />
            </ChatLink>
            <Button
              variant="icon"
              size="icon"
              className="size-8"
              title="Delete project"
              aria-label="Delete project"
              onClick={() =>
                startTransition(() => {
                  setIsModalOpen(true);
                })
              }
            >
              <Trash className="size-4" />
            </Button>
          </div>
          {chatList}
        </div>
      </div>
      <ConfirmModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onConfirm={() => {
          deleteProject(id);
        }}
        title="Delete Project"
        message={`Are you sure you want to delete the project "${name}"? This action cannot be undone.`}
      />
    </div>
  );
};
