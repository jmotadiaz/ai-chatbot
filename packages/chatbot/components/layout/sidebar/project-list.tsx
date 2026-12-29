import type { ClassNameValue } from "tailwind-merge";
import { User } from "next-auth";
import { Item } from "@/components/ui/item";
import ChatLink from "@/components/chat/link";
import { ProjectListItem } from "@/components/layout/sidebar/project-list-item";
import { ChatList } from "@/components/layout/sidebar/chat-list";
import { cn } from "@/lib/utils/helpers";
import { getProjectsByUserId } from "@/lib/features/project/queries";
import { SidebarSectionTitle } from "@/components/layout/sidebar/section-title";
import { SidebarRowsLoading } from "@/components/layout/sidebar/rows-loading";
import { AddProjectButton } from "@/components/layout/sidebar/add-project-button";

export interface ProjectListProps {
  limit?: number;
  className?: ClassNameValue;
  currentProjectId?: string | null | undefined;
  chatId?: string | null | undefined;
  user: User;
}

export const ProjectList: React.FC<ProjectListProps> = async ({
  className,
  limit = 10,
  currentProjectId,
  chatId,
  user,
}) => {
  const projects = await getProjectsByUserId({
    userId: user.id!,
    joinChats: true,
    limit,
  });

  return (
    <div className={cn("mt-5", className)}>
      <SidebarSectionTitle actions={<AddProjectButton />}>
        Projects
      </SidebarSectionTitle>
      <div role="list">
        <ChatLink href="/english-helper">
          <Item>English Helper</Item>
        </ChatLink>
        <ChatLink href="/image-editor">
          <Item>Image Editor</Item>
        </ChatLink>
        {projects.length > 0 && (
          <>
            {projects.map((project) => (
              <ProjectListItem
                key={project.id}
                id={project.id}
                name={project.name}
                currentProjectId={currentProjectId}
                chatList={<ChatList chats={project.chats} chatId={chatId} />}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
};

export const ProjectListLoading: React.FC<{ className?: ClassNameValue }> = ({
  className,
}) => {
  return (
    <div className={cn("mt-5", className)}>
      <SidebarSectionTitle>Projects</SidebarSectionTitle>
      <SidebarRowsLoading />
    </div>
  );
};
