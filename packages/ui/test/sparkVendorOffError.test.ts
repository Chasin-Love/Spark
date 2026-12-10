import { describe, expect, it } from "vitest";
import { isVendorOffError } from "../../desktop/src/main/vendorOffError";

describe("vendor-off error recognition", () => {
  it("knows the gate message", () => {
    expect(isVendorOffError(new Error("vendor endpoints are off; request not sent"), {})).toBe(true);
    expect(isVendorOffError({ message: "vendor endpoints are off" }, {})).toBe(true);
  });
  it("treats an empty bridged error as vendor-off only while the switch is off", () => {
    expect(isVendorOffError({}, {})).toBe(true);
    expect(isVendorOffError({}, { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" })).toBe(false);
  });
  it("does not hide real failures", () => {
    expect(isVendorOffError(new Error("timeout"), {})).toBe(false);
  });
});
