/** The type contract of the existing entry; it does not create a second copy of state or a forwarding implementation. */
export interface MarketingTouchControllerContract {
  createMarketingTouchController: typeof import("@/components/marketing-touch/marketingTouchController.js").createMarketingTouchController;
}
