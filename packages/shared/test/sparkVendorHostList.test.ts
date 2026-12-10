import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gateVendorOrigin, INERT_ENDPOINT_ORIGIN, isVendorHost } from "../src/zcodeEndpoint.js";

describe("one vendor host list for every gate (v135)", () => {
  it("covers z.ai, bigmodel.cn, zhipuai.cn and codegeex.cn, with subdomains", () => {
    for (const h of [
      "https://zcode.z.ai", "https://api.z.ai", "https://open.bigmodel.cn", "https://bigmodel.cn",
      "https://open.zhipuai.cn", "https://cdn.codegeex.cn", "https://codegeex.cn",
    ]) expect(isVendorHost(h)).toBe(true);
  });
  it("does not match look-alike or unrelated hosts", () => {
    for (const h of ["https://evilz.ai", "https://z.ai.example.com", "https://api.openai.com", "https://example.com", "not a url"])
      expect(isVendorHost(h)).toBe(false);
  });
  it("gate swaps the codegeex and zhipuai hosts for the inert address unless the switch is 1", () => {
    expect(gateVendorOrigin("https://cdn.codegeex.cn", {})).toBe(INERT_ENDPOINT_ORIGIN);
    expect(gateVendorOrigin("https://open.zhipuai.cn", {})).toBe(INERT_ENDPOINT_ORIGIN);
    expect(gateVendorOrigin("https://cdn.codegeex.cn", { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" })).toBe("https://cdn.codegeex.cn");
    expect(gateVendorOrigin("https://api.openai.com", {})).toBe("https://api.openai.com");
  });
  it("the CLI guard lists codegeex.cn too (same list)", () => {
    const src = readFileSync(
      resolve(import.meta.dirname, "../../../apps/spark-cli/packages/adapters/src/auth/vendor-endpoint-guard.ts"),
      "utf8",
    );
    expect(src).toContain("codegeex");
    expect(src).toContain("zhipuai");
  });
});
