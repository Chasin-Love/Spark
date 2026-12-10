import { MarketingBanner } from "@/components/marketing-touch/MarketingTouchProvider.js";
import { useMarketingBannerVisible } from "@/components/marketing-touch/useMarketingBannerVisible.js";
import { GlobalNoticeSurface } from "@/global-notice/GlobalNoticeSurface.js";
import type { GlobalNoticeStore } from "@/global-notice/globalNoticeStore.js";

/**
 * The arbitration layer of the shared bottom-left activity slot: the only place in the whole UI that depends on both the marketing reach and the global notification systems,
 * so this coupling converges to a single point, keeping the two feature modules from importing each other (no circular dependency).
 *
 * A pure read-only projection holding no state: when the claim-token banner is visible it takes the slot exclusively and overlays on top; only after the banner disappears/closes
 * is the highspeed share card shown in the same slot. Priority: claim-token banner > highspeed global notification.
 * When neither is visible GlobalNoticeSurface returns null, and the slot produces no extra DOM.
 */
export function SidebarBottomActivity({
  noticeStore,
}: {
  noticeStore?: GlobalNoticeStore | null;
} = {}) {
  const bannerVisible = useMarketingBannerVisible();
  if (bannerVisible) return <MarketingBanner />;
  // When not injected, GlobalNoticeSurface's default browserGlobalNoticeStore is used.
  return <GlobalNoticeSurface store={noticeStore ?? undefined} />;
}
