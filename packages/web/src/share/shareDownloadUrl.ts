/** Vendor master switch: the vendor home page is offered as a download link only when the build sets VITE_SPARK_ALLOW_VENDOR_ENDPOINTS=1. */
export const VENDOR_DOWNLOAD_URL = "https://forge.z.ai";

export function resolveShareDownloadUrl(env: object | undefined): string {
  const flag = (env as Record<string, unknown> | undefined)?.VITE_SPARK_ALLOW_VENDOR_ENDPOINTS;
  return typeof flag === "string" && flag.trim() === "1" ? VENDOR_DOWNLOAD_URL : "";
}
