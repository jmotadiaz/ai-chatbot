import React from "react";
import { Header } from "@/components/layout/header/header";
import { Logo } from "@/components/layout/header/logo";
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
        </Header.Left>
        <Header.Right>
          <ThemeToggle />
        </Header.Right>
      </Header.Container>

      <div className="w-full flex-1 pt-14">
        <HistoryLoading
          title="Session History"
          containerTestId="session-history-container"
          listLabel="Session history list"
        />
      </div>
    </>
  );
};

export default Loading;
