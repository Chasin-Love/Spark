/**
 * Device identifier: a singleton cache inside the renderer process
 *
 * Generation strategy:
 * - Desktop: use the deviceMid provided by the main process (SHA-256 of the userData path, stable and unique)
 * - Mobile (Web remote control): use a physical-property fingerprint (browserPlatform + screen.width/height + colorDepth),
 *   which resists browser/network/language/timezone changes and changes only when the phone changes
 */
import { createUuid } from "@spark/shared";

let cachedStreamClientId: string | null = null;

/**
 * Gets the stable device ID.
 *
 * Desktop: deviceMid (in-process singleton)
 * Mobile: physical-property fingerprint (browserPlatform | screen.width | screen.height | colorDepth)
 */
export function getStreamClientId(): string {
  if (cachedStreamClientId) {
    return cachedStreamClientId;
  }
  // Bugfix: previously each hook instance generated its own streamClientId, so the same device on different pages/instances
  // might send messages with different clientIds, and switching back to a task would be misjudged as "another device".
  // This is now a singleton inside the renderer process, ensuring all tasks on this device share the same clientId.
  // For mobile, a physical-property fingerprint is used instead of a random UUID, staying stable across browser/network/language/timezone changes.
  cachedStreamClientId = `renderer:${createUuid()}`;
  return cachedStreamClientId;
}

/**
 * Sets the stable device ID (provided by platform.getDeviceId()).
 * Must be called before the first call to getStreamClientId().
 */
export function setStreamClientId(deviceId: string): void {
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    // If an empty string is written when the deviceId injection fails, all instances would share "renderer:",
    // and the owner/observer filter would misjudge them as the same client. Fall back to an in-process stable random value here, to avoid collisions across instances.
    cachedStreamClientId = cachedStreamClientId ?? `renderer:fallback-${createUuid()}`;
    return;
  }
  cachedStreamClientId = `renderer:${normalizedDeviceId}`;
}

/**
 * Generates the mobile physical-property fingerprint.
 * Lets the mobile side generate a stable device ID itself before platform.getDeviceId() returns.
 */
export function generateMobileDeviceFingerprint(): string {
  const nav = globalThis.navigator as Navigator & { platform?: string };
  const platform = nav?.platform ?? "";
  const screenWidth = globalThis.screen?.width;
  const screenHeight = globalThis.screen?.height;
  const colorDepth = globalThis.screen?.colorDepth;
  const parts = [
    platform,
    screenWidth !== undefined ? String(screenWidth) : "",
    screenHeight !== undefined ? String(screenHeight) : "",
    colorDepth !== undefined ? String(colorDepth) : "",
  ];
  return parts.filter(Boolean).join("|");
}
