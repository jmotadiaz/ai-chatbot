export interface HeaderContainerProps {
  children?: React.ReactNode;
}

const Container: React.FC<HeaderContainerProps> = ({ children }) => {
  return (
    <header
      data-testid="header-container"
      className="fixed right-0 left-0 top-0 bg-(--background) z-30 transition-[left] duration-300 lg:group-data-[sidebar=open]/shell:left-72"
    >
      <div className="flex h-14 items-center justify-between gap-2 px-2 lg:px-3">
        {children}
      </div>
    </header>
  );
};

export interface HeaderLeftProps {
  children?: React.ReactNode;
}

const Left: React.FC<HeaderLeftProps> = ({ children }) => {
  return (
    <div className="flex min-w-0 flex-1 flex-row items-center gap-1">
      {children}
    </div>
  );
};

export interface HeaderRightProps {
  children?: React.ReactNode;
}

const Right: React.FC<HeaderRightProps> = function HeaderRight({ children }) {
  return (
    <div className="flex flex-row items-center gap-1 shrink-0">
      {children}
    </div>
  );
};

export interface Header {
  Container: React.FC<HeaderContainerProps>;
  Left: React.FC<HeaderLeftProps>;
  Right: React.FC<HeaderRightProps>;
}

export const Header: Header = {
  Container,
  Left,
  Right,
};
