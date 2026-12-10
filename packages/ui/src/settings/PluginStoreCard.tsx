import {
  Crown,
  Download,
  LoaderCircle,
  MoreHorizontal,
  Power,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { PluginStoreAvatar } from "@/settings/PluginStoreAvatar.js";
import {
  canUpdatePluginItem,
  isItemBusy,
  isStoreItemInstallBlocked,
  isUiPluginItem,
  resolveItemDescription,
  resolveItemDisplayName,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";

/** Common action set of store entries: the list card and the detail page share the same callbacks and in-progress state judgment. */
export interface PluginStoreActions {
  onOpenDetail: (pluginId: string) => void;
  onOpenUi?: (item: StorePluginItem) => void;
  /** Install or restore (a restorable built-in plugin goes through restoreBuiltin, the others through install). */
  onInstall: (item: StorePluginItem) => void;
  onUninstall: (pluginId: string) => void;
  onSetEnabled?: (pluginId: string, enabled: boolean) => void;
  /** Delete the explicit config of the current Workspace scope, so it falls back to User. */
  onResetConfig?: (pluginId: string) => void;
  onUpdate: (pluginId: string) => void;
  /** Trust the directory plugins declared by the project `plugins.dirs`; provided only by the settings page "Project" view. */
  onTrustWorkspacePlugin?: (pluginId: string) => void;
  activeOperations: ReadonlyArray<{ id: string }>;
  togglingPluginId: string | null;
}

/**
 * The project directory plugin is not trusted by the local user (docs/plugins/workspace-plugin-dir-trust.md).
 * Such plugins are forcibly disabled by the Agent: the switch is locked off, neither the enable menu nor the open UI is offered, and one must first "Trust" it.
 */
export function isWorkspaceTrustPending(item: Pick<StorePluginItem, "info"> | null | undefined) {
  return item?.info?.workspaceTrust?.state === "pending";
}

export function PluginStoreTrustPendingBadge({ item }: { item: StorePluginItem }) {
  const { intl } = useSparkIntl();
  if (!isWorkspaceTrustPending(item)) return null;
  const label = intl.formatMessage({ id: "settings.plugins.workspaceTrust.pending" });
  return (
    <ControlHintTooltip
      title={intl.formatMessage({ id: "settings.plugins.workspaceTrust.pendingHint" })}
    >
      <span
        data-testid="plugin-settings-trust-pending"
        data-plugin-id={item.id}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning-surface px-1.5 py-0.5 text-ui-sm leading-none whitespace-nowrap text-warning-surface-foreground"
        aria-label={label}
      >
        <ShieldAlert className="size-3" aria-hidden="true" />
        {label}
      </span>
    </ControlHintTooltip>
  );
}

export function PluginStoreTrustButton({
  item,
  actions,
  size = "sm",
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  size?: "sm" | "default" | "lg";
}) {
  const { intl } = useSparkIntl();
  if (!isWorkspaceTrustPending(item) || !actions.onTrustWorkspacePlugin) return null;
  const trusting = actions.togglingPluginId === item.id;
  return (
    <Button
      type="button"
      data-testid="plugin-settings-trust"
      data-plugin-id={item.id}
      variant="secondary"
      size={size}
      className="rounded-full"
      disabled={isItemBusy(item, actions)}
      aria-busy={trusting}
      onClick={(event) => {
        event.stopPropagation();
        actions.onTrustWorkspacePlugin?.(item.id);
      }}
    >
      {trusting ? (
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <ShieldCheck className="size-3.5" aria-hidden="true" />
      )}
      {intl.formatMessage({ id: "settings.plugins.workspaceTrust.trust" })}
    </Button>
  );
}

/**
 * Paid plan hint: when a catalog entry declares `listing.requiresPaidPlan`, show a gradient badge to the right of the title.
 * It expresses the usage condition "a paid plan is needed for it to work well", not "the plugin is a paid product" - it is not an install gate.
 * Store cards and the detail page title share the same gradient badge.
 * The badge uses short text, and the full condition is expressed by the Tooltip and aria-label; when the field is missing, the whole marker is not rendered.
 * The hover hint goes through ControlHintTooltip (the Root Provider's delayDuration=0, pops up instantly),
 * not the native title - the latter has a system delay of about 1s.
 */
export function PluginStorePaidPlanBadge({
  item,
}: {
  item: Pick<StorePluginItem, "id" | "listing">;
}) {
  const { intl } = useSparkIntl();
  if (!item.listing?.requiresPaidPlan) return null;
  const label = intl.formatMessage({ id: "settings.plugins.store.requiresPaidPlan" });
  const badgeLabel = intl.formatMessage({ id: "settings.plugins.store.paidPlanBadge" });
  return (
    <ControlHintTooltip title={label}>
      <span
        data-testid="plugin-store-paid-plan-badge"
        data-plugin-id={item.id}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-plugin-paid-plan-badge)] px-1.5 py-0.5 text-ui-sm leading-none whitespace-nowrap text-[var(--color-plugin-paid-plan-badge-foreground)]"
        aria-label={label}
      >
        <Crown className="size-3" aria-hidden="true" />
        {badgeLabel}
      </span>
    </ControlHintTooltip>
  );
}

/** The "..." menu of installed entries: enable/disable, update (when an update exists), uninstall. Shared by the card and the detail page. */
export function PluginStoreItemMenu({
  item,
  actions,
  triggerClassName,
  triggerVariant = "ghost",
  triggerSize = "icon-md",
  showEnabledAction = true,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  triggerClassName?: string;
  triggerVariant?: "ghost" | "outline";
  triggerSize?: "icon-md" | "icon-lg";
  showEnabledAction?: boolean;
}) {
  const { intl } = useSparkIntl();
  const enabled = item.info?.enabled ?? false;
  const busy = isItemBusy(item, actions);
  const canToggleEnabled =
    showEnabledAction &&
    Boolean(item.info && actions.onSetEnabled) &&
    !isWorkspaceTrustPending(item);
  // The divider should not render unconditionally following item.installed; when none of enable/disable/update/restore config appears,
  // the menu has only "Uninstall" left and an orphaned horizontal line remains above it. The divider is meaningful only when there are other action items before Uninstall.
  const hasActionsBeforeUninstall = canToggleEnabled;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/**
         * The original implementation declared data-testid twice, causing the TSX compile error TS17001,
         * so only one test id needs to be kept.
         */}
        <Button
          type="button"
          data-testid="plugin-store-item-menu"
          data-plugin-id={item.id}
          variant={triggerVariant}
          size={triggerSize}
          className={triggerClassName}
          aria-label={intl.formatMessage({ id: "settings.plugins.store.menu.label" })}
          onClick={(event) => event.stopPropagation()}
        >
          {busy ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <MoreHorizontal className="size-4" aria-hidden="true" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
        {canToggleEnabled ? (
          <DropdownMenuItem
            data-testid="plugin-store-menu-enabled"
            data-plugin-id={item.id}
            disabled={busy}
            onSelect={() => actions.onSetEnabled?.(item.id, !enabled)}
          >
            <Power className="size-4" aria-hidden="true" />
            {enabled
              ? intl.formatMessage({ id: "settings.plugins.store.menu.disable" })
              : intl.formatMessage({ id: "settings.plugins.store.menu.enable" })}
          </DropdownMenuItem>
        ) : null}
        {item.installed ? (
          <>
            {hasActionsBeforeUninstall ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              data-testid="plugin-store-menu-uninstall"
              data-plugin-id={item.id}
              variant="destructive"
              disabled={busy}
              onSelect={() => actions.onUninstall(item.id)}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.plugins.detail.uninstall" })}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Install/restore pill button (shared by the card of an uninstalled entry and the primary button of the detail page). */
export function PluginStoreInstallButton({
  item,
  actions,
  size = "sm",
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  size?: "sm" | "default" | "lg";
}) {
  const { intl } = useSparkIntl();
  // The latest catalog version requires a higher plugin API version (plugin-publishing.md §4.3): in the same place, swap in a non-clickable hint button.
  if (isStoreItemInstallBlocked(item)) {
    return (
      <Button
        type="button"
        data-testid="plugin-store-install"
        data-plugin-id={item.id}
        data-install-blocked="requires-update"
        variant="secondary"
        size={size}
        className="rounded-full"
        disabled
      >
        {intl.formatMessage({ id: "settings.plugins.store.extension.requiresUpdate" })}
      </Button>
    );
  }
  const installing =
    actions.activeOperations.some(
      (operation) => operation.id === `plugin:install:${item.name}@${item.marketplace}`,
    ) || actions.activeOperations.some((operation) => operation.id === `plugin:restore:${item.id}`);
  return (
    <Button
      type="button"
      data-testid="plugin-store-install"
      data-plugin-id={item.id}
      variant="secondary"
      size={size}
      className="rounded-full"
      disabled={installing}
      onClick={(event) => {
        event.stopPropagation();
        runUserAction({
          input: { featureId: "extension.plugin", action: "install", trigger: "button" },
          operation: () => actions.onInstall(item),
          completed: { resultSource: "optimistic_projection" },
          failureStage: "plugin_install",
        });
      }}
    >
      {installing ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
      {installing
        ? intl.formatMessage({ id: "settings.plugins.marketplace.installing" })
        : intl.formatMessage({ id: "settings.plugins.store.install" })}
    </Button>
  );
}

/** "Update available" badge of installed entries: marks directly in the list/card title row which plugin has an update, sharing the judgment with the detail page entry. */
export function PluginStoreUpdateBadge({
  item,
}: {
  item: Pick<StorePluginItem, "id" | "installedMeta" | "orphaned"> | null | undefined;
}) {
  const { intl } = useSparkIntl();
  if (!canUpdatePluginItem(item)) return null;
  const label = intl.formatMessage({ id: "settings.plugins.list.updateAvailable" });
  return (
    <span
      data-testid="plugin-store-update-badge"
      data-plugin-id={item?.id}
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-surface px-1.5 py-0.5 text-ui-sm leading-none whitespace-nowrap text-success-surface-foreground"
      aria-label={label}
    >
      <Download className="size-3" aria-hidden="true" />
      {label}
    </span>
  );
}

/** Inline "Update" pill: an installed entry with an update triggers the update in place, without entering the detail page. */
export function PluginStoreUpdateButton({
  item,
  actions,
  size = "sm",
}: {
  item: StorePluginItem | null | undefined;
  actions: PluginStoreActions;
  size?: "sm" | "default" | "lg";
}) {
  const { intl } = useSparkIntl();
  if (!item || !canUpdatePluginItem(item)) return null;
  const updating = actions.activeOperations.some(
    (operation) => operation.id === `plugin:update:${item.id}`,
  );
  return (
    <Button
      type="button"
      data-testid="plugin-store-card-update"
      data-plugin-id={item.id}
      variant="secondary"
      size={size}
      className="rounded-full"
      // Judged per plugin like the install button: while A is installing, B can still submit an update, and the backend runs them serially in submission order.
      disabled={isItemBusy(item, actions)}
      onClick={(event) => {
        event.stopPropagation();
        actions.onUpdate(item.id);
      }}
    >
      {updating ? (
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <Download className="size-3.5" aria-hidden="true" />
      )}
      {intl.formatMessage({ id: "settings.plugins.detail.update" })}
    </Button>
  );
}

/** Installed group header "Update all (N)": appears only when updatable plugins exist, with the same rule as the inline update buttons. */
export function PluginUpdateAllButton({
  items,
  actions,
  pending,
  onUpdateAll,
}: {
  items: readonly StorePluginItem[];
  actions: PluginStoreActions;
  pending: boolean;
  onUpdateAll: (pluginIds: string[]) => void;
}) {
  const { intl } = useSparkIntl();
  const pluginIds = items.filter(canUpdatePluginItem).map((item) => item.id);
  if (pluginIds.length === 0) return null;
  const updating =
    pending ||
    actions.activeOperations.some((operation) => operation.id.startsWith("plugin:update:"));
  return (
    <Button
      type="button"
      data-testid="plugin-settings-update-all"
      variant="outline"
      disabled={updating}
      onClick={() => onUpdateAll(pluginIds)}
    >
      {updating ? (
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <Download className="size-3.5" aria-hidden="true" />
      )}
      {intl.formatMessage(
        { id: "settings.plugins.updateAll" },
        { count: String(pluginIds.length) },
      )}
    </Button>
  );
}

/**
 * Store card (a two-column grid cell): 40px avatar + title/tags + single-line truncated description;
 * trailing action: installed -> always-on switch and hover uninstall menu, not installed -> install. Clicking the body enters the detail page.
 */
export function PluginStoreCard({
  item,
  actions,
  locale,
  management = false,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  locale: string;
  management?: boolean;
}) {
  const { intl } = useSparkIntl();
  const displayName = resolveItemDisplayName(item, locale);
  const description = resolveItemDescription(item, locale);
  // The whole card row uniformly enters the detail; opening the UI goes only through the "Open" button provided by the market on the right side of the session.
  const open = () => actions.onOpenDetail(item.id);
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="plugin-store-card"
      data-plugin-id={item.id}
      className="group/card flex min-w-0 cursor-pointer items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      onClick={open}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      }}
    >
      <PluginStoreAvatar item={item} className="size-10" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-ui-base font-medium leading-5 text-foreground">
            {displayName}
          </span>
          <PluginStorePaidPlanBadge item={item} />
          <PluginStoreUpdateBadge item={item} />
          <PluginStoreTrustPendingBadge item={item} />
        </div>
        {item.orphaned ? (
          <div
            data-testid="plugin-store-source-degraded"
            data-plugin-id={item.id}
            className="mt-0.5 flex items-center gap-1 truncate text-ui-sm text-warning"
          >
            <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {intl.formatMessage({ id: "settings.plugins.store.sourceMissing" })}
            </span>
          </div>
        ) : null}
        <div className="mt-0.5 min-h-5 truncate text-ui-caption leading-5 text-foreground-subtle">
          {description}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {item.installed ? (
          <>
            <PluginStoreTrustButton item={item} actions={actions} size="default" />
            <PluginStoreOpenUiButton item={item} actions={actions} size="default" />
            <PluginStoreUpdateButton item={item} actions={actions} size="default" />
            {item.info?.packageStatus !== "missing" ? (
              <PluginStoreItemMenu
                item={item}
                actions={actions}
                showEnabledAction={false}
                triggerClassName="text-foreground-subtle opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
              />
            ) : null}
            {/* The loading hint while toggling is carried only by the "..." menu button (isItemBusy includes togglingPluginId).
                A separate LoaderCircle used to be placed here; when the switch is clicked the card is in hover/focus-within and the menu button shows,
                so two spinners appeared side by side for the same state. The switch itself keeps disabled + aria-busy. */}
            {item.info && actions.onSetEnabled ? (
              <Switch
                className="after:-inset-x-2"
                data-testid={
                  management ? "plugin-settings-enabled-switch" : "plugin-store-enabled-switch"
                }
                data-plugin-id={item.id}
                checked={item.info.enabled}
                // While awaiting trust the Agent has forcibly disabled it; the switch only expresses "will not run" and cannot be operated.
                disabled={isItemBusy(item, actions) || isWorkspaceTrustPending(item)}
                aria-busy={actions.togglingPluginId === item.id}
                aria-label={intl.formatMessage(
                  {
                    id: item.info.enabled
                      ? "settings.plugins.toggle.disable"
                      : "settings.plugins.toggle.enable",
                  },
                  { plugin: displayName },
                )}
                onClick={(event) => event.stopPropagation()}
                onCheckedChange={(enabled) => actions.onSetEnabled?.(item.id, enabled)}
              />
            ) : null}
          </>
        ) : (
          <PluginStoreInstallButton item={item} actions={actions} size="default" />
        )}
      </div>
    </div>
  );
}

export function PluginStoreOpenUiButton({
  item,
  actions,
  size = "sm",
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  size?: "sm" | "default" | "lg";
}) {
  const { intl } = useSparkIntl();
  if (
    !item.installed ||
    !isUiPluginItem(item) ||
    !actions.onOpenUi ||
    isWorkspaceTrustPending(item)
  )
    return null;
  return (
    <Button
      type="button"
      size={size}
      variant="secondary"
      data-testid="plugin-store-open-ui"
      data-plugin-id={item.id}
      disabled={isItemBusy(item, actions)}
      onClick={(event) => {
        event.stopPropagation();
        actions.onOpenUi?.(item);
      }}
    >
      {intl.formatMessage({
        id:
          (item.info?.enabled ?? item.installedMeta?.enabled)
            ? "settings.plugins.store.ui.open"
            : "settings.plugins.store.menu.enable",
      })}
    </Button>
  );
}
