import type { ImgHTMLAttributes } from "react";
import { cn } from "@/components/lib/utils.js";

type GlmMonochromeIconProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src">;

// Neutral provider icon (kept under the old export name so callers do not change).
// It no longer ships a vendor bitmap; it draws a plain spark in the text colour.
export function GlmMonochromeIcon({ className, alt = "" }: GlmMonochromeIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      fill="currentColor"
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      className={cn("shrink-0 text-current", className)}
    >
      <path d="M50 4 L61 39 L96 50 L61 61 L50 96 L39 61 L4 50 L39 39 Z" />
    </svg>
  );
}
