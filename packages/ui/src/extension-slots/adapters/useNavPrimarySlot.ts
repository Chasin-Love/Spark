import { useCallback, useMemo } from "react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useOpenExtensionView } from "@/extension-slots/adapters/extensionViewsContext.js";
import {
  useExtensionSlotsState,
  useExtensionsService,
  useReloadExtensions,
} from "@/extension-slots/adapters/useExtensionSlots.js";
import { useOpenSlotSurface } from "@/extension-slots/adapters/useOpenSlotSurface.js";
import {
  selectNavPrimaryItems,
  sortNavPrimaryItems,
} from "@/extension-slots/domain/slotSelectors.js";
import type {
  NavPrimaryItem,
  NavPrimarySlotModel,
  NavPrimarySlotProps,
} from "@/extension-slots/contract.js";

/**
 * Render model for nav.primary (docs/plugins/extension-host.md §16.4): null when there is no extension facade (Web, mobile remote control).
 * Clicks all open in the right panel: view opens the extension view tab (the same entry as launch page items), surface opens the MCP App page.
 * The right panel is shown only in the main conversation view, so it first goes back to the conversation; this is not a new main view, and the item has no selected state.
 * When the extension process has stopped, clicking a view item reloads instead; surface items do not go through the extension process and open as usual.
 */
export function useNavPrimarySlot(props: NavPrimarySlotProps): NavPrimarySlotModel | null {
  const service = useExtensionsService();
  const { locale } = useSparkIntl();
  const { table, snapshot, status } = useExtensionSlotsState(service, (state) => ({
    table: state.table,
    snapshot: state.snapshot,
    status: state.status,
  }));
  const openView = useOpenExtensionView();
  const reload = useReloadExtensions();
  const openSurface = useOpenSlotSurface(props);
  const { onShowChat } = props;
  const items = useMemo(
    () => sortNavPrimaryItems(selectNavPrimaryItems({ table, snapshot, status }), locale),
    [locale, snapshot, status, table],
  );
  const open = useCallback(
    (item: NavPrimaryItem) => {
      // A click is a user action, with low frequency.
      logger.lifecycle.info("[extension-slots] nav.primary open", {
        itemId: item.itemId,
        target: item.target.kind,
        hostStopped: item.hostStopped,
      });
      if (item.hostStopped) {
        reload?.();
        return;
      }
      onShowChat?.();
      if (item.target.kind === "view") {
        if (!openView?.(item.target.id)) {
          logger.lifecycle.warn("[extension-slots] nav.primary view unavailable", {
            itemId: item.itemId,
            viewId: item.target.id,
          });
        }
        return;
      }
      openSurface({ itemId: item.itemId, pluginId: item.pluginId, surfaceId: item.target.id });
    },
    [onShowChat, openSurface, openView, reload],
  );
  return useMemo(() => (service ? { items, open } : null), [items, open, service]);
}
