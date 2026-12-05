import fs from "fs";
import os from "os";
import path from "path";

/**
 * Vendor engine download gate. OFF unless the user turned it on:
 * - Settings > General > "Vendor engine download" (stored as vendorEngineEnabled in ~/.spark/v2/setting.json), or
 * - SPARK_VENDOR_ENGINE=1 in the environment (for builds without the app).
 * Never throws. Anything unreadable means OFF.
 */
export function isVendorEngineEnabled({ env = process.env, homeDir = os.homedir() } = {}) {
  if (env.SPARK_VENDOR_ENGINE === "1") return true;
  try {
    const raw = fs.readFileSync(path.join(homeDir, ".spark", "v2", "setting.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.vendorEngineEnabled === true) return true;
    if (parsed && parsed.settings && parsed.settings.vendorEngineEnabled === true) return true;
  } catch {
    // no settings file yet means the default: off
  }
  return false;
}
