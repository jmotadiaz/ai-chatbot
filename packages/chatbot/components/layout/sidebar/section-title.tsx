import { cn } from "@/lib/utils/helpers";

export interface SidebarSectionTitleProps
  extends React.ComponentProps<"div"> {
  children: React.ReactNode;
  /** Icon actions of the section, aligned with the row actions below. */
  actions?: React.ReactNode;
}

export const SidebarSectionTitle: React.FC<SidebarSectionTitleProps> = ({
  children,
  actions,
  className,
  ...props
}) => {
  return (
    <div
      className={cn("flex h-8 items-center gap-1 pr-1 pl-3", className)}
      {...props}
    >
      <h2 className="flex-1 truncate text-[13px] font-medium text-muted-foreground">
        {children}
      </h2>
      {actions}
    </div>
  );
};
