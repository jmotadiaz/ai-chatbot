"use client";

import type { LucideProps } from "lucide-react";
import type { ComponentType } from "react";

export interface FileBrowserEmptyStateProps {
  Icon: ComponentType<LucideProps>;
  title: string;
  description?: string;
}

export const FileBrowserEmptyState: React.FC<FileBrowserEmptyStateProps> = ({
  Icon,
  title,
  description,
}) => (
  <div className="flex flex-col items-center justify-center gap-2 px-8 py-16 text-center">
    <Icon size={32} className="text-muted-foreground" />
    <p className="text-sm font-medium text-foreground">{title}</p>
    {description && (
      <p className="text-sm text-muted-foreground">{description}</p>
    )}
  </div>
);
