import type { ClassValue } from "clsx";
import type { ComponentType } from "react";
import { Square, type LucideProps } from "lucide-react";
import { cn } from "@/lib/utils/helpers";
import { SpinnerIcon } from "@/components/ui/icons";

const VARIANT_CLASSES = {
  ghost:
    "text-muted-foreground enabled:hover:bg-secondary-accent enabled:hover:text-foreground disabled:opacity-40",
  outline:
    "border border-border text-foreground enabled:hover:bg-secondary-accent",
  solid:
    "bg-foreground text-background enabled:hover:opacity-90 disabled:bg-secondary-accent disabled:text-muted-foreground",
};

export interface ChatControlProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "children"
> {
  Icon: ComponentType<LucideProps>;
  isLoading?: boolean;
  /** Makes the loading state stoppable: it turns into a "Stop" button. */
  onLoadingClick?: () => void;
  className?: ClassValue;
  isActive?: boolean;
  /**
   * `solid` marks the one action that sends the message; every other control
   * stays `ghost`. Defaults to `solid` for submit buttons.
   */
  variant?: keyof typeof VARIANT_CLASSES;
}

export const ChatControl = ({
  Icon,
  className,
  isLoading = false,
  disabled,
  onLoadingClick,
  isActive,
  type = "button",
  variant = type === "submit" ? "solid" : "ghost",
  ...buttonProps
}: ChatControlProps) => {
  const canStop = isLoading && !!onLoadingClick;
  const baseClasses = cn(
    "grid size-9 shrink-0 place-items-center rounded-lg transition-[color,background-color,opacity] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
    VARIANT_CLASSES[canStop ? "outline" : variant],
  );

  return (
    <>
      {isLoading ? (
        <button
          type="button"
          {...buttonProps}
          {...(canStop && { "aria-label": "Stop", title: "Stop" })}
          onClick={onLoadingClick}
          className={cn(
            baseClasses,
            canStop ? "cursor-pointer" : "cursor-not-allowed",
            className,
          )}
        >
          {canStop ? (
            <Square size={14} className="fill-current" />
          ) : (
            <SpinnerIcon />
          )}
        </button>
      ) : (
        <button
          type={type}
          disabled={disabled}
          className={cn(
            baseClasses,
            "enabled:cursor-pointer",
            isActive && "bg-blue-500/10 text-blue-700 dark:text-blue-300",
            className,
          )}
          {...buttonProps}
        >
          <Icon {...({ strokeWidth: 2, size: 18 } as Record<string, unknown>)} />
        </button>
      )}
    </>
  );
};
