import type { ReactNode } from "react";
import { PluginIcon } from "@/components/PluginIcon.js";
import type { StorePluginItem } from "@/settings/pluginStoreListing.js";

/**
 * Store entry avatar: listing.icon (https only) takes priority, and when loading fails or it is missing, it degrades to
 * a neutral Blocks icon in a `bg-surface` rounded-square container, to avoid too many decorative colors for plugins without an image,
 * and to keep the same outer shape as the real icon, preventing a circle/square visual jump when the image fails to load.
 * The icon asset in the design is only the graphic itself, and the outer semantic container handles the theme background; applying
 * dark:invert to the whole image would invert brand colors such as Android green, so the original resource colors are kept here.
 */
export function PluginStoreAvatar({
  item,
  className,
  iconClassName,
  fallbackIcon,
}: {
  item: Pick<StorePluginItem, "name" | "listing"> & Partial<Pick<StorePluginItem, "id">>;
  className?: string;
  iconClassName?: string;
  fallbackIcon?: ReactNode;
}) {
  return (
    <PluginIcon
      src={item.listing?.icon}
      pluginId={item.id}
      className={className}
      iconClassName={iconClassName}
      fallbackIcon={fallbackIcon}
    />
  );
}
