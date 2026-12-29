export interface HistoryLoadingProps {
  title: string;
  containerTestId: string;
  listLabel: string;
}

/** Frame of `SearchableHistory` while its first page is on the way. */
export const HistoryLoading: React.FC<HistoryLoadingProps> = ({
  title,
  containerTestId,
  listLabel,
}) => (
  <div
    data-testid={containerTestId}
    className="mx-auto w-full max-w-212 px-4 pt-4 pb-6 sm:px-6"
  >
    <h1 className="mb-4 text-[22px] font-semibold">{title}</h1>
    <div className="mb-3 h-10 w-full rounded-lg border border-border" />
    <ul
      className="max-h-[calc(100svh-12.5rem)] divide-y divide-border overflow-hidden rounded-xl border border-border"
      aria-label={listLabel}
    >
      {Array.from({ length: 12 }).map((_, index) => (
        <li key={index} className="flex h-11 items-center px-3.5">
          <div className="h-3.5 w-1/2 animate-pulse rounded bg-secondary-accent" />
        </li>
      ))}
    </ul>
  </div>
);
