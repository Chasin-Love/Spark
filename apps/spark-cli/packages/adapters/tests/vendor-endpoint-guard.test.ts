import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VendorEndpointDisabledError,
  assertVendorEndpointAllowed,
  createCliOAuthClient,
  isVendorHost,
} from "../src/auth/index.js";

describe("vendor endpoint guard", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("recognises vendor hosts only", () => {
    expect(isVendorHost("https://api.z.ai/x")).toBe(true);
    expect(isVendorHost("https://open.bigmodel.cn/x")).toBe(true);
    expect(isVendorHost("https://api.anthropic.com/x")).toBe(false);
    expect(isVendorHost("https://notz.ai.example.com/x")).toBe(false);
  });

  it("blocks vendor hosts unless the master switch is on", () => {
    vi.stubEnv("SPARK_ALLOW_VENDOR_ENDPOINTS", "");
    expect(() => assertVendorEndpointAllowed("https://forge.z.ai/api/v1")).toThrow(
      VendorEndpointDisabledError,
    );
    expect(() => assertVendorEndpointAllowed("https://api.kimi.com/v1")).not.toThrow();
    vi.stubEnv("SPARK_ALLOW_VENDOR_ENDPOINTS", "1");
    expect(() => assertVendorEndpointAllowed("https://forge.z.ai/api/v1")).not.toThrow();
  });

  it("vendor browser login never sends a request when the switch is off", async () => {
    vi.stubEnv("SPARK_ALLOW_VENDOR_ENDPOINTS", "");
    const request = vi.fn();
    const client = createCliOAuthClient({ providerId: "zai", httpClient: { request } as never });
    await expect(client.init({ pollToken: "t" })).rejects.toThrow(VendorEndpointDisabledError);
    expect(request).not.toHaveBeenCalled();
  });
});
