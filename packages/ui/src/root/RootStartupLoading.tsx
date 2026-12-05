import sparkLogoUrl from "@/assets/spark/spark-logo.png";
import type { ReactNode } from "react";
import { cn } from "@/components/lib/utils.js";

interface RootStartupLoadingProps {
  label: string;
  children?: ReactNode;
  busy?: boolean;
}

export function RootStartupLoading({ label, children, busy = true }: RootStartupLoadingProps) {
  return (
    <div
      // On Web the global html/body/#root give way to the Electron transparent background, and after React takes over it replaces the HTML startup shell.
      // Here the blocking state must carry the theme background itself, otherwise the remote control link would keep showing the browser's white background while Root recovers.
      className="flex h-full min-h-dvh flex-col items-center justify-center gap-6 bg-background text-foreground"
      role="status"
      aria-busy={busy}
      aria-label={label}
      data-testid="root-startup-loading"
    >
      <img
        src={sparkLogoUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        width={160}
        height={160}
        className="size-40 select-none object-contain"
        data-testid="root-startup-logo"
      />
      {children}
    </div>
  );
}

/** Initialization and onboarding share the brand icon, keeping the background, stroke, corner radius and logo proportions consistent. */
export function SparkStartupLogoBadge({
  animated = true,
  size = "default",
}: {
  animated?: boolean;
  size?: "default" | "titlebar";
}) {
  // The approved v12 tile (navy square with the glowing yin-yang) is shown whole and unframed.
  // It used to sit shrunk inside a second black rounded box, which made it look like an older logo.
  return (
    <div
      data-desktop-logo-badge={size === "titlebar" ? "true" : undefined}
      className={cn("relative flex items-center justify-center", size === "titlebar" ? "size-5" : "size-24")}
    >
      <SparkStartupLogo className="size-full object-contain" animated={animated} />
    </div>
  );
}

export function SparkStartupLogo({
  className,
  animated = true,
}: {
  className?: string;
  animated?: boolean;
}) {
  // Spark logo v12 (private use only, see assets/spark/NOTICE.txt).
  return (
    <img
      src={sparkLogoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("shrink-0 select-none", animated && "animate-pulse", className)}
    />
  );
}
