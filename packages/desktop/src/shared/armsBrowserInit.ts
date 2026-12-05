import armsRum from "@arms/rum-electron/browser";
import type { SparkRuntimeEnv } from "@spark/shared";
import { buildArmsBrowserInitConfig } from "./armsRumShared.js";

let bootstrapped = false;

/**
 * Initialize the Browser SDK as early as possible in preload or the renderer entry.
 * Reason: a Vite `type="module"` main.tsx often runs only after window.load, and perf-collector sendPerf's only in the load callback;
 * init only at the renderer entry would leave beforeReport at perf=0 for a long time; it must be called at the end of preload (after the ARMS frame preload has injected Bridge).
 */
export function initArmsBrowserRumOnce(runtimeEnv: SparkRuntimeEnv): boolean {
  if (bootstrapped) {
    return true;
  }

  const bridge =
    typeof globalThis !== "undefined" &&
    (globalThis as { ArmsEventBridge?: { send?: unknown } }).ArmsEventBridge;
  const winBridge =
    typeof window !== "undefined" &&
    (window as { ArmsEventBridge?: { send?: (payload: string) => void } }).ArmsEventBridge;
  const resolved = bridge || winBridge;
  if (!resolved || typeof resolved.send !== "function") {
    return false;
  }

  bootstrapped = true;
  try {
    // Bugfix: Vite define does not write the same-named globalThis property; the entry injects the runtime explicitly,
    // avoiding local dev events under a production product environment leaking into ARMS prod.
    armsRum.init(buildArmsBrowserInitConfig(runtimeEnv));
  } catch (error) {
    bootstrapped = false;
    console.warn("[arms] renderer RUM init failed:", error);
    return false;
  }

  // Extreme race: the page is already complete at init; re-fire load to trigger sendPerf
  if (typeof document !== "undefined" && document.readyState === "complete") {
    window.dispatchEvent(new Event("load"));
  }
  return true;
}

/** The ARMS frame preload in preload may run one frame later than this script; a short retry avoids Bridge not being ready */
export function scheduleArmsBrowserRumInit(runtimeEnv: SparkRuntimeEnv, maxAttempts = 50): void {
  let attempts = 0;
  const tick = (): void => {
    if (initArmsBrowserRumOnce(runtimeEnv)) {
      return;
    }
    attempts += 1;
    if (attempts < maxAttempts) {
      setTimeout(tick, 0);
    } else {
      console.warn("[arms] ArmsEventBridge is unavailable, skipping the renderer RUM initialization");
    }
  };
  tick();
}
