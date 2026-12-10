import { describe, expect, it } from "vitest";
import {
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  INERT_ENDPOINT_ORIGIN,
  isInertEndpointOrigin,
  resolveSparkEndpointOrigin,
} from "../../shared/src/forgeEndpoint.js";

// The desktop app asks resolveSparkEndpointOrigin where "the Spark server" is (client configs, help config,
// remote control, updates). Without the vendor switch that answer must be the inert loopback address.
describe("vendor default endpoint origin is gated", () => {
  it("production default is inert without the switch", () => {
    const origin = resolveSparkEndpointOrigin({ env: "production", gateEnv: {} });
    expect(origin).toBe(INERT_ENDPOINT_ORIGIN);
    expect(isInertEndpointOrigin(origin)).toBe(true);
  });
  it("test default and a z.ai override are inert too", () => {
    expect(isInertEndpointOrigin(resolveSparkEndpointOrigin({ env: "test", gateEnv: {} }))).toBe(true);
    expect(
      isInertEndpointOrigin(
        resolveSparkEndpointOrigin({ env: "test", overrideOrigin: "https://forge.z.ai", gateEnv: {} }),
      ),
    ).toBe(true);
  });
  it("with the switch on, the vendor default is returned", () => {
    expect(
      resolveSparkEndpointOrigin({ env: "production", gateEnv: { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" } }),
    ).toBe(DEFAULT_SPARK_ENDPOINT_ORIGIN);
  });
  it("your own server is never touched by the gate", () => {
    expect(
      resolveSparkEndpointOrigin({ env: "test", overrideOrigin: "https://my.server.example", gateEnv: {} }),
    ).toBe("https://my.server.example");
  });
});

import { resolveRuntimeSparkEndpointOrigin } from "../../shared/src/forgeEndpoint.js";
describe("runtime resolver honours the env it is given", () => {
  it("switch passed in env turns the vendor default on; without it, inert", () => {
    expect(resolveRuntimeSparkEndpointOrigin({ SPARK_ENV: "production", SPARK_ALLOW_VENDOR_ENDPOINTS: "1" })).toBe(
      DEFAULT_SPARK_ENDPOINT_ORIGIN,
    );
    expect(isInertEndpointOrigin(resolveRuntimeSparkEndpointOrigin({ SPARK_ENV: "production" }))).toBe(true);
  });
});
