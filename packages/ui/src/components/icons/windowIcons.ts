import { createLucideIcon } from "lucide-react";

/**
 * The single source of Lucide icons' default stroke width.
 * Both the App's Root and the share page's standalone entry inject this value through LucideProvider,
 * avoiding each entry writing its own and making the same component's icons inconsistent in weight.
 */
export const DEFAULT_LUCIDE_STROKE_WIDTH = 1.5;

// The user-provided window graphics are rendered with Lucide, dropping the white background and inheriting the theme foreground color and global stroke width.
export const WindowMaximizeIcon = createLucideIcon("WindowMaximize", [
  [
    "path",
    {
      d: "M17.4444 5H6.55556C5.69645 5 5 5.69645 5 6.55556V17.4444C5 18.3036 5.69645 19 6.55556 19H17.4444C18.3036 19 19 18.3036 19 17.4444V6.55556C19 5.69645 18.3036 5 17.4444 5Z",
      key: "frame",
    },
  ],
]);

export const WindowRestoreIcon = createLucideIcon("WindowRestore", [
  ["path", { d: "M9 5H13C16.3137 5 19 7.68629 19 11V15", key: "back" }],
  ["rect", { x: "5", y: "9", width: "10", height: "10", rx: "2", key: "front" }],
]);
