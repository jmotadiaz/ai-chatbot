import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { cn, handleCopy } from "@/lib/utils/helpers";

export interface CopyBlockProps {
  children?: React.ReactNode;
  text: string | null | undefined;
  className?: string;
  iconClassName?: string;
}

export interface CopyButtonProps {
  text: string | null | undefined;
  label?: string;
  className?: string;
}

export const CopyButton: React.FC<CopyButtonProps> = ({
  text,
  label = "Copy code",
  className,
}) => {
  const [success, setSuccess] = useState(false);
  const handleCopyClick = async () => {
    const successCopy = await handleCopy(text)();
    if (successCopy) {
      setSuccess(true);
      setTimeout(() => setSuccess(false), 2000);
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopyClick}
      className={cn(
        "cursor-pointer text-muted-foreground transition-colors hover:text-foreground",
        className
      )}
      aria-label={label}
      title={label}
    >
      {success ? <Check size={16} /> : <Copy size={16} />}
    </button>
  );
};

export const CopyBlock: React.FC<CopyBlockProps> = ({
  children,
  text,
  className,
  iconClassName,
}) => (
  <div className={cn("relative", className)}>
    <div className="absolute top-2 right-2 flex items-center">
      <CopyButton text={text} className={iconClassName} />
    </div>
    {children}
  </div>
);
