import React from "react";
import { Header } from "@/components/layout/header/header";
import { Logo } from "@/components/layout/header/logo";
import { NewChatHeader } from "@/components/chat/new";
import { ThemeToggle } from "@/components/layout/header/theme-toggle";
import { HistoryLoading } from "@/components/history/history-loading";
import { SidebarContainer } from "@/components/layout/sidebar/container";

const Loading: React.FC = () => {
  return (
    <>
      <SidebarContainer />
      <Header.Container>
        <Header.Left>
          <Logo />
          <NewChatHeader />
        </Header.Left>
        <Header.Right>
          <ThemeToggle />
        </Header.Right>
      </Header.Container>

      <div className="w-full flex-1 pt-14">
        <HistoryLoading
          title="Chat History"
          containerTestId="history-container"
          listLabel="Chat history list"
        />
      </div>
    </>
  );
};

export default Loading;


