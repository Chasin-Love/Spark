import { cn } from "@/components/lib/utils.js";
import { SparkStartupLogoBadge } from "@/root/RootStartupLoading.js";

export function WindowsTopLeftLogo({
  className,
  imageClassName,
}: {
  className?: string;
  imageClassName?: string;
}) {
  return (
    <div
      className={cn(
        // The logo base and outer placeholder are unified to 20px, keeping the original center points (27px / 29px).
        "absolute left-1 top-1 mt-px ml-px z-20 flex h-12 items-center px-3 [app-region:drag]",
        className,
      )}
    >
      <span
        role="img"
        aria-label="Spark"
        data-testid="settings-logo"
        className={cn(
          "pointer-events-none flex size-5 items-center justify-center select-none",
          imageClassName,
        )}
      >
        <SparkStartupLogoBadge size="titlebar" animated={false} />
      </span>
    </div>
  );
}
