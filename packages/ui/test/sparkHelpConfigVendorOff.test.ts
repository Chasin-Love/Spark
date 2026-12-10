// v144: the help/community config reader must make no request when vendor endpoints are off,
// and the caller must treat the refusal as the quiet "vendor off" case (no warning).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isVendorOffError } from "../../desktop/src/main/vendorOffError.js";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("help config reader with vendor endpoints off (v144)", () => {
  it("refuses before reading a token, building headers or fetching", () => {
    const s = read("../../desktop/src/main/desktopHelpConfig.ts");
    const gate = s.indexOf("isInertEndpointOrigin(endpointOrigin)");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(s.indexOf("resolveOptionalSparkAuthorization(options"));
    expect(gate).toBeLessThan(s.indexOf("return read("));
    expect(s).toContain("vendor endpoints are off; help config not fetched");
  });
  it("the refusal text is recognised as vendor-off, so no warning is logged", () => {
    expect(isVendorOffError(new Error("vendor endpoints are off; help config not fetched"), {})).toBe(true);
    expect(isVendorOffError(new Error("socket hang up"), {})).toBe(false);
  });
  it("the community lookup logs the quiet line for that refusal", () => {
    const s = read("../../desktop/src/main/desktopCommandHandlers.ts");
    expect(s).toContain('[community] remote config skipped (vendor off)');
  });
});
