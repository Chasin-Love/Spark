import type { SparkAppLogoProps } from "@/components/mobile-ui/contract.js";
import { cn } from "@/components/lib/utils.js";
import appLogoUrl from "@/assets/spark/spark-logo.png";

/**
 * The same app logo as the desktop title bar's top-left (rounded square + Z glyph, with its own background, works in dark and light themes).
 * Decorative image: the caller places readable brand text next to it, so screen readers do not announce it twice.
 */
export function SparkAppLogo({ className }: SparkAppLogoProps) {
  return (
    <img
      src={appLogoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      // Stable test/E2E hook: the bundler may inline the SVG as a data URL, so assertions cannot rely on the file name.
      data-app-logo="zcode"
      className={cn("shrink-0 select-none object-contain", className)}
    />
  );
}
