import { ChevronUp, ChevronDown, ChevronsDown, ChevronsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/helpers";

/**
 * All four controls always render: a `show*` flag that is false disables
 * its control instead of removing it, so the group keeps one stable shape
 * and position while scrolling.
 */
interface ChatNavigationProps {
  showPrev: boolean;
  showNext: boolean;
  showBottom: boolean;
  showTop: boolean;
  scrollToPrev: () => void;
  scrollToNext: () => void;
  scrollToBottom: () => void;
  scrollToTop: () => void;
  className?: string;
}

const ChatNavigationButton: React.FC<{
  onClick: () => void;
  ariaLabel: string;
  disabled: boolean;
  children: React.ReactNode;
}> = ({ onClick, ariaLabel, disabled, children }) => (
  <Button
    variant="icon"
    size="icon"
    type="button"
    className="size-8"
    onClick={onClick}
    aria-label={ariaLabel}
    title={ariaLabel}
    disabled={disabled}
  >
    {children}
  </Button>
);

export const ChatNavigation: React.FC<ChatNavigationProps> = ({
  showPrev,
  showNext,
  showBottom,
  showTop,
  scrollToPrev,
  scrollToNext,
  scrollToBottom,
  scrollToTop,
  className,
}) => {
  return (
    <div
      className={cn(
        // Next to the text column where there is room for it, over its bottom
        // right corner where there is not.
        "absolute right-3 bottom-2 z-10 flex rounded-lg border border-border bg-background p-0.5 lg:right-[max(1rem,calc(50%-29.5rem))] lg:bottom-3 lg:flex-col",
        className
      )}
      data-testid="chat-navigation-wrapper"
    >
      <ChatNavigationButton
        onClick={scrollToTop}
        ariaLabel="Scroll to top"
        disabled={!showTop}
      >
        <ChevronsUp className="size-4" />
      </ChatNavigationButton>
      <ChatNavigationButton
        onClick={scrollToPrev}
        ariaLabel="Previous message"
        disabled={!showPrev}
      >
        <ChevronUp className="size-4" />
      </ChatNavigationButton>
      <ChatNavigationButton
        onClick={scrollToNext}
        ariaLabel="Next message"
        disabled={!showNext}
      >
        <ChevronDown className="size-4" />
      </ChatNavigationButton>
      <ChatNavigationButton
        onClick={scrollToBottom}
        ariaLabel="Scroll to bottom"
        disabled={!showBottom}
      >
        <ChevronsDown className="size-4" />
      </ChatNavigationButton>
    </div>
  );
};
