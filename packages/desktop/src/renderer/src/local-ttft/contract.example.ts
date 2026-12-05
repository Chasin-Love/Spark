import type { IPlatformService } from "@spark/shared";
import { initializeDesktopLocalTtft } from "./contract.js";

/** The platform provides logging and the original telemetry capability through dependency injection. */
export function installLocalTtft(platform: IPlatformService): () => void {
  return initializeDesktopLocalTtft(platform);
}
