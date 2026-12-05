// 47e: production builds swap offPeakMockGateway.ts for this stub (see packages/desktop/tsup.config.ts),
// so the test gateway (fixed port, no auth, forwards to the user's coding-plan endpoint) is not in the shipped app.
// Same exports as the real module. The mock is never enabled and cannot be started.
import type { OffPeakMockGatewayDeps, OffPeakMockGatewayHandle, OffPeakMockGatewayOptions } from "./offPeakMockGateway.js";

export function isOffPeakMockEnabled(_env: NodeJS.ProcessEnv = process.env): boolean {
  return false;
}

export async function startOffPeakMockGateway(
  _deps: OffPeakMockGatewayDeps,
  _options?: OffPeakMockGatewayOptions & { port?: number },
): Promise<OffPeakMockGatewayHandle> {
  throw new Error("The off-peak test gateway is not part of this build.");
}
