import { describe, expect, it } from "vitest";
import {
  buildBigModelApiUrl,
  buildRuntimeZaiBusinessUrl,
  buildRuntimeSparkApiUrl,
  isInertEndpointOrigin,
  resolveBigModelApiOrigin,
  resolveRuntimeSparkEndpointOrigin,
  resolveZaiBusinessBaseUrl,
  resolveZaiOAuthOrigin,
} from "../../shared/src/zcodeEndpoint.js";

// Coding Plan / Start Plan screens and usage monitors build every vendor URL from these helpers.
// With the vendor switch off they must all point at the inert loopback address.
const OFF: Record<string, string | undefined>[] = [{}, { ZCODE_ENV: "test" }, { SPARK_ALLOW_VENDOR_ENDPOINTS: "0" }];
describe("plan screens stay inert without the vendor switch", () => {
  for (const env of OFF) {
    it(`inert for ${JSON.stringify(env)}`, () => {
      expect(isInertEndpointOrigin(resolveBigModelApiOrigin(env))).toBe(true);
      expect(isInertEndpointOrigin(resolveZaiBusinessBaseUrl(env))).toBe(true);
      expect(isInertEndpointOrigin(resolveZaiOAuthOrigin(env))).toBe(true);
      expect(isInertEndpointOrigin(resolveRuntimeSparkEndpointOrigin(env))).toBe(true);
      for (const u of [
        buildBigModelApiUrl(env, "/api/monitor/usage/quota/limit"),
        buildRuntimeZaiBusinessUrl(env, "/api/monitor/usage/quota/limit"),
        buildRuntimeSparkApiUrl(env, "/v1/x"),
      ]) {
        expect(u.startsWith("http://127.0.0.1:9")).toBe(true);
      }
    });
  }
  it("real hosts return only when the switch is on", () => {
    const on = { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" };
    expect(isInertEndpointOrigin(resolveBigModelApiOrigin(on))).toBe(false);
    expect(isInertEndpointOrigin(resolveZaiBusinessBaseUrl(on))).toBe(false);
  });
});
