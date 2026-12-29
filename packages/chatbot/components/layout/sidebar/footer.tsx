export interface SidebarFooterProps {
  children: React.ReactNode;
}

export const SidebarFooter = ({ children }: SidebarFooterProps) => {
  return <div className="relative border-t border-border p-2">{children}</div>;
};

