import { describe, expect, it } from "vitest";
import {
  GEN_UI_STATIC_DOMAINS,
  GEN_UI_VENDOR_STATIC_DOMAIN,
  resolveGenUiStaticDomains,
} from "../src/gen-ui/contract.js";

describe("gen-ui CSP allow-list keeps the vendor host behind the master switch", () => {
  it("flag unset: vendor host is not in the allow-list", () => {
    expect(resolveGenUiStaticDomains({})).not.toContain(GEN_UI_VENDOR_STATIC_DOMAIN);
    expect(resolveGenUiStaticDomains(undefined)).not.toContain("forge.z.ai");
  });
  it("flag set to anything but 1: vendor host is still absent", () => {
    for (const v of ["0", "true", "", "yes"])
      expect(resolveGenUiStaticDomains({ SPARK_ALLOW_VENDOR_ENDPOINTS: v })).not.toContain("forge.z.ai");
  });
  it("v135: public CDNs and fonts are off by default (empty list)", () => {
    expect(resolveGenUiStaticDomains({})).toEqual([]);
    expect(resolveGenUiStaticDomains(undefined)).toEqual([]);
    expect(resolveGenUiStaticDomains({ SPARK_ALLOW_GENUI_CDN: "yes" })).toEqual([]);
  });
  it("v135: SPARK_ALLOW_GENUI_CDN=1 brings the public list back, still without the vendor host", () => {
    const on = resolveGenUiStaticDomains({ SPARK_ALLOW_GENUI_CDN: "1" });
    expect(on).toEqual([
      "cdnjs.cloudflare.com", "esm.sh", "cdn.jsdelivr.net", "unpkg.com",
      "fonts.googleapis.com", "fonts.gstatic.com", "fonts.bunny.net",
    ]);
    expect(on).not.toContain("forge.z.ai");
  });
  it("RISK DOCUMENTED: with SPARK_ALLOW_VENDOR_ENDPOINTS=1 the vendor host is added back", () => {
    expect(resolveGenUiStaticDomains({ SPARK_ALLOW_VENDOR_ENDPOINTS: "1" })).toContain("forge.z.ai");
  });
  it("the exported constant follows the process environment of this run", () => {
    const on = process.env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1";
    expect(GEN_UI_STATIC_DOMAINS.includes("forge.z.ai")).toBe(on);
  });
});
