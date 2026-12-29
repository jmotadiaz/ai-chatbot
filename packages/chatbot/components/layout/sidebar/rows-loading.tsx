const WIDTHS = ["w-3/4", "w-1/2", "w-2/3"];

export const SidebarRowsLoading: React.FC = () => (
  <div aria-hidden="true">
    {WIDTHS.map((width) => (
      <div key={width} className="flex h-9 items-center px-3">
        <div className={`h-3 ${width} animate-pulse rounded bg-secondary-accent`} />
      </div>
    ))}
  </div>
);
