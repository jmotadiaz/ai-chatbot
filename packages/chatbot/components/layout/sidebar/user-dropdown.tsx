"use client";
import { signOut } from "next-auth/react";
import { ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils/helpers";
import { Dropdown, useDropdown } from "@/components/ui/dropdown";
export interface UserDropdownProps {
  email: string;
}

export const UserDropdown = ({ email }: UserDropdownProps) => {
  const { getDropdownPopupProps, getDropdownTriggerProps, isShown } =
    useDropdown();
  return (
    <Dropdown.Container>
      <button
        className="flex h-9 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 text-sm text-foreground transition-colors select-none hover:bg-secondary-accent"
        {...getDropdownTriggerProps()}
      >
        <span className="truncate">{email}</span>
        <ChevronUp
          size={16}
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-300",
            isShown ? "rotate-180" : "rotate-0",
          )}
        />
      </button>
      <Dropdown.Popup {...getDropdownPopupProps()} className="w-full">
        <div className="flex flex-col">
          <a
            href="/api-keys"
            className="w-full text-left px-4 py-2 text-sm hover:bg-secondary-accent cursor-pointer border-b border-border"
          >
            API Keys
          </a>
          <button
            className="w-full text-left px-4 py-2 text-sm hover:bg-secondary-accent cursor-pointer"
            onClick={() => signOut()}
          >
            Sign out
          </button>
        </div>
      </Dropdown.Popup>
    </Dropdown.Container>
  );
};
