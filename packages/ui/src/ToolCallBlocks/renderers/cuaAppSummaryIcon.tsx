import { useEffect, useState, type ReactNode } from "react";
import type { ApplicationIconRequest } from "@spark/shared";
import { cn } from "@/components/lib/utils.js";
import { useToolPresentationCapabilities } from "@/ToolCallBlocks/presentationCapabilities.js";
import { CUA_TOOL_ICON } from "@/ToolCallBlocks/renderers/cuaIcon.js";

export function CuaAppSummaryIcon({
  bundleId,
  fallback,
  iconRequest,
  name,
  className,
}: {
  bundleId?: string;
  /**
   * What to show when the icon cannot be resolved (platform has no resolver, Linux has no locator, read failed).
   * Defaults to the CUA icon; the node_repl tool card passes its own icon, so the same card does not
   * jump to another pointer graphic when resolution fails.
   */
  fallback?: ReactNode;
  iconRequest?: ApplicationIconRequest | string | null;
  name: string;
  className?: "size-4" | "size-5";
}) {
  const platform = useToolPresentationCapabilities();
  const [iconDataUrl, setIconDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setIconDataUrl(null);
    const request = iconRequest ?? bundleId;
    if (!request || !platform?.getApplicationIcon) return () => undefined;
    void platform
      .getApplicationIcon(request)
      .then((result) => {
        if (active) setIconDataUrl(result?.iconDataUrl ?? null);
      })
      .catch(() => {
        if (active) setIconDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [bundleId, iconRequest, platform]);

  return iconDataUrl ? (
    <img
      src={iconDataUrl}
      alt={name}
      className={cn(className ?? "size-4", "shrink-0 rounded-sm object-contain")}
    />
  ) : (
    (fallback ?? CUA_TOOL_ICON)
  );
}
