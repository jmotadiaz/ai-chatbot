export interface HeaderTitleProps {
  /** Where the page lives; hidden on phones, where the title needs the room. */
  context?: React.ReactNode;
  children: React.ReactNode;
}

export const HeaderTitle: React.FC<HeaderTitleProps> = ({
  context,
  children,
}) => (
  <div className="flex min-w-0 items-center gap-2 px-2 text-sm">
    {context && (
      <span className="hidden shrink-0 items-center gap-2 text-muted-foreground lg:flex">
        {context}
        <span aria-hidden="true">/</span>
      </span>
    )}
    <span data-testid="header-title" className="truncate font-medium">
      {children}
    </span>
  </div>
);
