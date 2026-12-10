import { z } from "zod";
import { INERT_ENDPOINT_ORIGIN } from "./forgeEndpoint.js";

export const REWARDS_PARTITION = "persist:spark-rewards";
export const REWARDS_CONTEXT_EVENT = "forge-rewards-context";
export const rewardsContextSchema = z.object({
  theme: z.enum(["zai-light", "zai-dark"]),
  locale: z.enum(["zh-CN", "en-US"]),
  auth: z.object({
    status: z.enum(["ready", "anonymous"]),
    provider: z.enum(["zai", "zai_cn", "bigmodel"]).nullable(),
    revision: z.number().int().nonnegative(),
  }),
});
export type RewardsContext = z.infer<typeof rewardsContextSchema>;

export function isTrustedRewardsUrl(
  value: string,
  options: { dev?: boolean; e2e?: boolean; allowVendor?: boolean } = {},
): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    // Vendor master switch: the vendor rewards host is trusted only with SPARK_ALLOW_VENDOR_ENDPOINTS=1
    // (or an explicit allowVendor from a caller that already resolved the switch).
    const allowVendor =
      options.allowVendor === true ||
      (typeof process !== "undefined" && process.env?.SPARK_ALLOW_VENDOR_ENDPOINTS === "1");
    const trusted =
      (allowVendor && url.origin === "https://forge.z.ai") ||
      (options.dev === true && url.origin === "http://localhost:3000") ||
      (options.e2e === true &&
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname));
    return (
      trusted &&
      /^\/(cn|en)\/rewards\/?$/.test(url.pathname) &&
      url.searchParams.get("embedded") === "app"
    );
  } catch {
    return false;
  }
}

export function resolveRewardsOrigin(options: {
  env: "test" | "production";
  dev?: boolean;
  override?: string;
  e2e?: boolean;
  /** Vendor master switch: without it the vendor rewards host is never returned (private copy). */
  allowVendor?: boolean;
}): string {
  const vendor = "https://forge.z.ai";
  const gate = (origin: string) =>
    origin === vendor && options.allowVendor !== true ? INERT_ENDPOINT_ORIGIN : origin;
  try {
    if (
      options.override &&
      isTrustedRewardsUrl(buildRewardsUrl(options.override, "en-US", "zai-dark"), options)
    )
      return gate(new URL(options.override).origin);
  } catch {
    // When the config value is invalid, fall back to the trusted environment address, so a menu click does not throw directly.
  }
  return gate(vendor);
}

export function buildRewardsUrl(
  origin: string,
  locale: string,
  theme: RewardsContext["theme"],
): string {
  const url = new URL(`/${locale === "zh-CN" ? "cn" : "en"}/rewards`, origin);
  url.searchParams.set("embedded", "app");
  url.searchParams.set("theme", theme);
  return url.toString();
}
