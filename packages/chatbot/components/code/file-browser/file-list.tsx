"use client";

export interface FileListProps {
  children: React.ReactNode;
}

export const FileList: React.FC<FileListProps> = ({ children }) => (
  <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">{children}</ul>
);
