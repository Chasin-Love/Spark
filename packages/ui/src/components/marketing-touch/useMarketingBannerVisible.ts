import { useContext, useSyncExternalStore } from "react";
import { isMarketingBannerRenderable } from "@/components/marketing-touch/marketingTouchController.js";
import { MarketingTouchContext } from "@/components/marketing-touch/MarketingTouchProvider.js";

// With no controller present, subscribe with a noop and keep the snapshot false, matching GlobalNoticeSurface's null-safe style.
const subscribeNoop = () => () => {};

/**
 * The arbitration layer (SidebarBottomActivity) uses this to read-subscribe whether the bottom-left token banner is visible;
 * the source of truth stays controller.store; this hook holds no state of its own.
 */
export function useMarketingBannerVisible(): boolean {
  const controller = useContext(MarketingTouchContext);
  return useSyncExternalStore(
    controller ? controller.store.subscribe : subscribeNoop,
    () => (controller ? isMarketingBannerRenderable(controller.store.getState().banner) : false),
    () => false,
  );
}
