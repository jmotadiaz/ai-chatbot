"use client";
import { LogoIcon } from "@/components/ui/icons";
import { useSidebarContext } from "@/app/providers";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils/helpers";

const logoClass = cn(
  buttonVariants({ variant: "icon", size: "icon" }),
  "text-foreground",
);

/** Opens the sidebar. Hidden while it is docked, which shows its own logo. */
export const Logo = () => {
  const { showSidebar, toggleSidebar } = useSidebarContext();
  return (
    <button
      type="button"
      className={cn(logoClass, "lg:group-data-[sidebar=open]/shell:hidden")}
      onClick={toggleSidebar}
      aria-label="Toggle sidebar"
      aria-expanded={showSidebar}
    >
      <LogoIcon className="size-6" />
    </button>
  );
};

export const SidebarLogo = () => {
  const { setShowSidebar } = useSidebarContext();
  return (
    <button
      type="button"
      className={logoClass}
      onClick={() => setShowSidebar(false)}
      aria-label="Close sidebar"
      title="Close sidebar"
    >
      <LogoIcon className="size-6" />
    </button>
  );
};
