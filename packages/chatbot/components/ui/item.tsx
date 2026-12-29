import { cn } from "@/lib/utils/helpers";

export interface ItemProps extends React.ComponentProps<"div"> {
  children?: React.ReactNode;
  loading?: boolean;
  active?: boolean;
}

export const Item: React.FC<ItemProps> = ({
  children,
  loading,
  className,
  active,
  ...props
}) => {
  return (
    <div
      data-active={active ? "true" : undefined}
      className={cn(
        "group/item px-3 py-2 text-sm text-foreground hover:bg-secondary-accent has-focus-visible:bg-secondary-accent rounded-lg transition-colors select-none",
        { "bg-secondary-accent animate-pulse duration-600": loading },
        { "bg-secondary-accent": active },
        className
      )}
      {...props}
    >
      <div
        className={cn("flex items-center gap-2.5", {
          "opacity-0": loading,
        })}
        role="listitem"
      >
        {children}
      </div>
    </div>
  );
};
