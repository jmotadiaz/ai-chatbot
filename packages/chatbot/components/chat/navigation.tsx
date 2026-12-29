import { ChevronUp, ChevronDown, ChevronsDown, ChevronsUp } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/helpers";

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

const buttonVariants = {
  initial: { opacity: 0, scale: 0.8 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.8 },
};

const buttonTransition = {
  duration: 0.25,
  ease: "easeInOut" as const,
};

const ChatNavigationButton: React.FC<{
  onClick: () => void;
  ariaLabel: string;
  children: React.ReactNode;
}> = ({ onClick, ariaLabel, children }) => (
  <motion.div
    variants={buttonVariants}
    initial="initial"
    animate="animate"
    exit="exit"
    transition={buttonTransition}
  >
    <Button
      variant="icon"
      size="icon"
      type="button"
      className="size-8"
      onClick={onClick}
      aria-label={ariaLabel}
      title={ariaLabel}
    >
      {children}
    </Button>
  </motion.div>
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
        // corner where there is not.
        "absolute right-3 bottom-2 z-10 flex rounded-lg border border-border bg-background p-0.5 not-has-[button]:hidden lg:right-[max(1rem,calc(50%-29.5rem))] lg:bottom-3 lg:flex-col",
        className
      )}
      data-testid="chat-navigation-wrapper"
    >
      <AnimatePresence>
        {showTop && (
          <ChatNavigationButton
            key="top"
            onClick={scrollToTop}
            ariaLabel="Scroll to top"
          >
            <ChevronsUp className="size-4" />
          </ChatNavigationButton>
        )}
        {showPrev && (
          <ChatNavigationButton
            key="prev"
            onClick={scrollToPrev}
            ariaLabel="Previous message"
          >
            <ChevronUp className="size-4" />
          </ChatNavigationButton>
        )}
        {showNext && (
          <ChatNavigationButton
            key="next"
            onClick={scrollToNext}
            ariaLabel="Next message"
          >
            <ChevronDown className="size-4" />
          </ChatNavigationButton>
        )}
        {showBottom && (
          <ChatNavigationButton
            key="bottom"
            onClick={scrollToBottom}
            ariaLabel="Scroll to bottom"
          >
            <ChevronsDown className="size-4" />
          </ChatNavigationButton>
        )}
      </AnimatePresence>
    </div>
  );
};
