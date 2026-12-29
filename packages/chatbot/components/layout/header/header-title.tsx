export interface HeaderTitleProps {
  /**
   * Where the page lives (e.g. the project a session belongs to). Shown at
   * a reduced size on phones so context and title fit side by side instead
   * of the context being hidden there.
   */
  context?: React.ReactNode;
  children: React.ReactNode;
}

export const HeaderTitle: React.FC<HeaderTitleProps> = ({
  context,
  children,
}) => (
  <div className="flex min-w-0 items-center gap-1.5 px-2 text-xs lg:gap-2 lg:text-sm">
    {context && (
      <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground lg:gap-2">
        <span className="min-w-0 truncate">{context}</span>
        <span aria-hidden="true" className="shrink-0">
          /
        </span>
      </span>
    )}
    <span
      data-testid="header-title"
      className="min-w-0 truncate font-medium"
    >
      {children}
    </span>
  </div>
);
