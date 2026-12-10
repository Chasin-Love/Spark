import { contextBridge } from "electron";
import { installRewardsPageBridge, isTrustedRewardsUrl } from "@spark/shared";

// Ordinary pages and third-party navigation must not inherit the invite page's bridge; only host-approved dev mode allows localhost.
if (
  isTrustedRewardsUrl(window.location.href, {
    dev: process.argv.includes("--spark-rewards-dev"),
    e2e: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
    allowVendor: process.env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1",
  })
) {
  contextBridge.executeInMainWorld({ func: installRewardsPageBridge, args: [] });
}
