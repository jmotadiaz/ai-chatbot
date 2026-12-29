import { X } from "lucide-react";
import { cn } from "@/lib/utils/helpers";

export interface SkillChipProps {
  name: string;
  onRemove?: () => void;
  className?: string;
}

export const SkillChip: React.FC<SkillChipProps> = ({
  name,
  onRemove,
  className,
}) => (
  <span
    className={cn(
      "inline-flex h-7 max-w-full items-center gap-1 rounded-lg bg-blue-500/10 px-2.5 text-[13px] text-blue-700 dark:text-blue-300",
      className,
    )}
  >
    <span className="truncate">{name}</span>
    {onRemove && (
      <button
        type="button"
        onClick={onRemove}
        className="-mr-1.5 grid size-5 cursor-pointer place-items-center rounded-md hover:bg-blue-500/15"
        aria-label={`Remove ${name} skill`}
      >
        <X size={12} />
      </button>
    )}
  </span>
);
