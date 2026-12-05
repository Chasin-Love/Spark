import { RollingToolbarLabel } from "@/chat-input-toolbar/RollingToolbarLabel.js";
import { ControlShortcutBadge } from "@/ControlShortcutBadge.js";

export function ComposerEffortHeading({
  label,
  value,
  shortcut,
}: {
  label: string;
  value: string;
  shortcut?: string;
}) {
  return (
    <div className="mb-1 flex items-center gap-2 text-ui-base">
      <span className="text-ui-sm text-foreground-subtle">{label}</span>
      <span data-testid="composer-thought-value">
        <RollingToolbarLabel label={value} />
      </span>
      {/* The muted color of the generic Kbd is not defined in the current theme; the same key cap as the toolbar Tooltip is reused to avoid bare text. */}
      {shortcut ? (
        <ControlShortcutBadge className="ml-auto" data-testid="composer-effort-shortcut">
          {shortcut}
        </ControlShortcutBadge>
      ) : null}
    </div>
  );
}
