import { cn } from "@/lib/utils/helpers";

export type MainProps = React.ComponentProps<"main">;

export const Main: React.FC<MainProps> = ({ className, ...props }) => {
  return (
    <main
      className={cn(
        "h-svh flex flex-col justify-center w-full stretch",
        className
      )}
      {...props}
    />
  );
};
