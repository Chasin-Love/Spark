import { readFile } from "node:fs/promises";
import {
  resolvePreinstalledToolsCatalog,
  type PreinstalledToolConfiguration,
} from "@spark/shared/preinstalled-tools";
import preinstalledToolCatalog from "@desktop/preinstalled-tools/catalog.json" with { type: "json" };

declare const __SPARK_PREINSTALL_TEST_BUILD__: boolean;

const PREINSTALLED_TOOLS_CDN_BASE_URL = "https://cdn-forge.z.ai/forge/preinstalled-tools";
const PREINSTALLED_TOOLS_CDN_BASE_URL_ENV = "SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL";

/** With an override variable set, use the candidates in written order; by default use only the official CDN of already-deployed resources. */
function resolvePreinstalledToolsCdnBaseUrls(): string[] {
  const override = process.env[PREINSTALLED_TOOLS_CDN_BASE_URL_ENV]
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (override?.length) return override;
  // Vendor master switch: the Z.ai CDN is used only when SPARK_ALLOW_VENDOR_ENDPOINTS=1.
  if (process.env.SPARK_ALLOW_VENDOR_ENDPOINTS !== "1") {
    return ["http://127.0.0.1:9/forge/preinstalled-tools"];
  }
  return [PREINSTALLED_TOOLS_CDN_BASE_URL];
}

/**
 * Main only assembles the build config; the Host need not wait for this read or tool initialization.
 * Returning null means the manifest is unavailable: tool attribution is unknown, and the preinstall process must not reclaim any entry or directory by catalog.
 * Fix reason: any assembly failure used to become an empty list in Main, and the preinstall process treated it as all tools moved out of catalog,
 * revoking entries and deleting installed resources (including the Python add-on area).
 */
export async function loadPreinstalledToolsCatalog(logger: {
  error(...args: unknown[]): void;
}): Promise<PreinstalledToolConfiguration[] | null> {
  try {
    const catalog: unknown =
      __SPARK_PREINSTALL_TEST_BUILD__ && process.env.SPARK_E2E_PREINSTALLED_TOOLS_CATALOG
        ? JSON.parse(await readFile(process.env.SPARK_E2E_PREINSTALLED_TOOLS_CATALOG, "utf8"))
        : preinstalledToolCatalog;
    const { tools, downloadBaseUrlsError } = resolvePreinstalledToolsCatalog(
      catalog,
      process.platform,
      process.arch,
      resolvePreinstalledToolsCdnBaseUrls(),
    );
    if (downloadBaseUrlsError)
      logger.error(
        `[preinstalled-tools] invalid ${PREINSTALLED_TOOLS_CDN_BASE_URL_ENV}; all tools have no target`,
        downloadBaseUrlsError,
      );
    return tools;
  } catch (error) {
    logger.error("[preinstalled-tools] invalid static target configuration", error);
    return null;
  }
}
