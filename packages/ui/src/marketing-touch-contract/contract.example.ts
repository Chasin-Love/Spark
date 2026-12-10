import type { MarketingTouchControllerContract } from "@/marketing-touch-contract/contract.js";

/** The assembler passes in the existing factories and dependencies, and does not start a separate lifecycle through the contract. */
export function exampleMarketingTouchController(
  contract: MarketingTouchControllerContract,
  ...args: Parameters<MarketingTouchControllerContract["createMarketingTouchController"]>
) {
  return contract.createMarketingTouchController(...args);
}
