import { ControlShortcutBadge } from "@/ControlShortcutBadge.js";
import { cn } from "@/components/lib/utils.js";

/** Each key keeps its own keycap, reusing the app-wide shortcut hint's styling and platform font. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <ControlShortcutBadge
      // Reason: the old keycaps used an undefined muted color token and rendered transparent; unified to reuse the shared shortcut badge.
      className={cn("pointer-events-none min-w-4 select-none justify-center gap-1", className)}
      {...props}
    />
  );
}

/** Keycap combo container: lays a combo's keys out horizontally (gap-1), e.g. Cmd + K. */
function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
