import { initArmsBrowserRumOnce } from "../../shared/armsBrowserInit.js";

/** The renderer-entry fallback (the main path already init'd in preload, avoiding module scripts running later than load) */
export function bootstrapArmsBrowserRum(): void {
  initArmsBrowserRumOnce(import.meta.env.DEV ? "development" : "production");
}
