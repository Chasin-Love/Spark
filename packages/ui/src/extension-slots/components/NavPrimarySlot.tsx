import { memo } from "react";
import { TID_NAV_PRIMARY_ITEM } from "@spark/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useNavPrimarySlot } from "@/extension-slots/adapters/useNavPrimarySlot.js";
import { resolveExtensionIcon } from "@/extension-slots/components/extensionIcons.js";
import type { NavPrimarySlotProps } from "@/extension-slots/contract.js";

/** Show "99+" when the unread count exceeds this. */
const NAV_BADGE_DISPLAY_MAX = 99;

/**
 * nav.primary slot: in the left main navigation after "Plugin Marketplace", one item per plugin (docs/plugins/extension-host.md §16.4).
 * Styled like built-in navigation rows (ghost, lg, full row width) but with no selected state: a click opens in the right panel and the main view stays the conversation.
 * When the extension process has stopped, view entries carry "Stopped" and "Reload" (the hover hint is "Extension stopped"), and a click reloads;
 * MCP App entries are not affected.
 * Has content only when the desktop local Host provides the extension facade; Web and mobile remote control do not render it.
 */
export const NavPrimarySlot = memo(function NavPrimarySlot(props: NavPrimarySlotProps) {
  const { intl } = useSparkIntl();
  const model = useNavPrimarySlot(props);
  if (!model || model.items.length === 0) return null;
  // Navigation rows are narrow: the row holds only the short labels "Stopped" and "Reload" so the title fits; the full "Extension stopped" is in the hover hint.
  const stoppedTag = intl.formatMessage({ id: "extensions.nav.stopped" });
  const stoppedLabel = intl.formatMessage({ id: "extensions.launcher.stopped" });
  const reloadLabel = intl.formatMessage({ id: "extensions.launcher.reload" });
  return (
    <>
      {model.items.map((item) => {
        const Icon = resolveExtensionIcon(item.icon);
        const hint = item.hostStopped ? `${stoppedLabel} · ${reloadLabel}` : item.tooltip;
        // Unread marker (§18.1 H11): a number uses the same small label as "Stopped", and "dot" uses the task list's unread dot.
        const badge = item.hostStopped ? undefined : item.badge;
        const badgeLabel =
          badge === undefined
            ? null
            : badge === "dot"
              ? intl.formatMessage({ id: "extensions.nav.badge.dot" })
              : intl.formatMessage({ id: "extensions.nav.badge.count" }, { count: badge });
        const accessibleName = item.hostStopped
          ? `${item.label} · ${hint}`
          : badgeLabel
            ? `${item.label} · ${badgeLabel}`
            : item.label;
        const button = (
          <Button
            key={item.itemId}
            type="button"
            variant="ghost"
            size="lg"
            className="w-full justify-start gap-2"
            data-testid={TID_NAV_PRIMARY_ITEM}
            data-extension-item={item.itemId}
            data-extension-target={item.target.kind}
            data-extension-host-stopped={item.hostStopped ? "true" : "false"}
            data-extension-badge={badge === undefined ? "" : String(badge)}
            aria-label={accessibleName}
            onClick={() => model.open(item)}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
            {badge === "dot" ? (
              <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-icon-blue" />
            ) : badge !== undefined ? (
              <span
                aria-hidden
                className="inline-flex h-4 shrink-0 items-center rounded-sm bg-tag px-1 text-ui-xs font-medium tabular-nums"
              >
                {badge > NAV_BADGE_DISPLAY_MAX ? `${NAV_BADGE_DISPLAY_MAX}+` : badge}
              </span>
            ) : null}
            {item.hostStopped ? (
              <>
                <span className="inline-flex h-4 shrink-0 items-center rounded-sm bg-tag px-1 text-ui-xs font-medium">
                  {stoppedTag}
                </span>
                <span className="shrink-0 text-ui-sm text-foreground-subtle">{reloadLabel}</span>
              </>
            ) : null}
          </Button>
        );
        return hint ? (
          <ControlHintTooltip key={item.itemId} title={hint} side="right">
            {button}
          </ControlHintTooltip>
        ) : (
          button
        );
      })}
    </>
  );
});
