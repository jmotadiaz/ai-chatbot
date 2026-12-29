"use client";

import * as React from "react";
import { ChevronUp } from "lucide-react";
import { startTransition, useState } from "react";

import { cn } from "@/lib/utils/helpers";
import type { DropdownPopupProps } from "@/components/ui/dropdown";
import { Dropdown } from "@/components/ui/dropdown";

export const useSelect = <T extends string>({
  value,
  onValueChange,
  id,
}: {
  value: T;
  id: string;
  onValueChange: (value: T) => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);

  const handleValueChange = (newValue: T) => {
    onValueChange(newValue);
    startTransition(() => {
      setIsOpen(false);
    });
  };

  const toggle = () => {
    startTransition(() => {
      setIsOpen((prev) => !prev);
    });
  };

  const close = () => {
    startTransition(() => {
      setIsOpen(false);
    });
  };

  return {
    getSelectTriggerProps: () => ({
      toggle,
      isOpen,
      value,
      id,
    }),
    getSelectContentProps: () => ({
      isShown: isOpen,
      close,
      id,
    }),
    getSelectItemProps: (itemValue: T) => ({
      value: itemValue,
      onValueChange: handleValueChange,
      selected: value === itemValue,
    }),
  };
};

export interface SelectContainerProps {
  children: React.ReactNode;
  className?: string;
}

const SelectContainer: React.FC<SelectContainerProps> = ({
  children,
  className,
}) => {
  return (
    <Dropdown.Container className={cn("min-w-0 text-sm", className)}>
      {children}
    </Dropdown.Container>
  );
};

export interface SelectTriggerProps<
  T extends string,
> extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  isOpen?: boolean;
  value: T;
  id: string;
  className?: string;
  toggle?: () => void;
}

function SelectTriggerComponent<T extends string>({
  className,
  isOpen,
  value,
  toggle,
  id,
  ...props
}: SelectTriggerProps<T>) {
  return (
    <button
      type="button"
      role="combobox"
      aria-controls={`dropdown-${id}`}
      aria-expanded={isOpen}
      className={cn(
        "flex h-9 max-w-full items-center gap-2 rounded-md px-2 font-semibold text-foreground select-none cursor-pointer transition-colors enabled:hover:bg-secondary-accent",
        className,
      )}
      {...props}
      onClick={toggle}
    >
      <span className="block truncate">{value}</span>
      <ChevronUp
        size={16}
        className={cn(
          "shrink-0 transition-transform duration-300",
          isOpen ? "rotate-0" : "rotate-180",
        )}
      />
    </button>
  );
}

export interface SelectContentProps {
  children: React.ReactNode;
  className?: string;
  isShown: boolean;
  close: () => void;
  id: string;
  variant?: DropdownPopupProps["variant"];
}

const SelectDropdownComponent: React.FC<SelectContentProps> = ({
  children,
  className,
  isShown,
  close,
  id,
  variant = "bottom-right",
}) => {
  return (
    <Dropdown.Popup
      id={`dropdown-${id}`}
      isShown={isShown}
      close={close}
      variant={variant}
      className={cn("p-0 overflow-auto", className)}
    >
      <div className="flex flex-col">{children}</div>
    </Dropdown.Popup>
  );
};

export interface SelectItemProps<
  T extends string,
> extends React.HTMLAttributes<HTMLDivElement> {
  value: T;
  children: React.ReactNode;
  className?: string;
  onValueChange: (value: T) => void;
  selected: boolean;
}

function SelectItemComponent<T extends string>({
  value,
  className,
  children,
  onValueChange,
  selected,
  ...props
}: SelectItemProps<T>): React.ReactNode {
  return (
    <div
      role="option"
      aria-selected={selected}
      className={cn(
        "relative flex w-full cursor-pointer select-none items-center px-3 py-2 whitespace-nowrap",
        "hover:bg-secondary-accent active:bg-secondary-accent/70",
        selected && "bg-secondary-accent",
        className,
      )}
      onClick={() => {
        onValueChange?.(value);
      }}
      {...props}
    >
      <div className="flex items-center w-full">{children}</div>
    </div>
  );
}

export const Select = {
  Container: SelectContainer,
  Trigger: SelectTriggerComponent,
  Dropdown: SelectDropdownComponent,
  Item: SelectItemComponent,
};
