import { cn } from "@/components/lib/utils.js";

/** Model editor only: the border only marks overrides, Hover/focus use the same base color, and site-wide controls are not modified. */
export function modelEditorControlStyle(overridden: boolean, selected?: boolean) {
  return cn(
    "outline-none focus-visible:ring-0",
    overridden
      ? "border-primary/35 hover:border-primary/35 focus-visible:border-primary/35"
      : "border-border hover:border-border focus-visible:border-border",
    // In light theme selected and hover were both 5%, so no change was visible after a click; only the square's base color is strengthened, and the override border is unchanged.
    selected === true
      ? "bg-foreground/15 bg-clip-border hover:bg-foreground/20 focus-visible:bg-foreground/20"
      : selected === false
        ? "bg-transparent hover:bg-hover focus-visible:bg-hover"
        : "bg-input hover:bg-hover focus-visible:bg-hover",
  );
}
