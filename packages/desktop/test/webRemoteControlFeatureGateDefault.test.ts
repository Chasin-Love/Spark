import { describe, expect, it } from "vitest";
import {
  createWebRemoteControlFeatureGate,
  isPhoneRemoteEnabledByEnv,
} from "../src/main/webRemoteControlFeatureGate";

describe("phone remote control default (#45d)", () => {
  it("is off unless SPARK_ENABLE_PHONE_REMOTE=1", () => {
    expect(isPhoneRemoteEnabledByEnv({})).toBe(false);
    expect(isPhoneRemoteEnabledByEnv({ SPARK_ENABLE_PHONE_REMOTE: "0" })).toBe(false);
    expect(isPhoneRemoteEnabledByEnv({ SPARK_ENABLE_PHONE_REMOTE: "true" })).toBe(false);
    expect(isPhoneRemoteEnabledByEnv({ SPARK_ENABLE_PHONE_REMOTE: "1" })).toBe(true);
  });
  it("a disabled gate refuses and says how to turn it on", () => {
    const gate = createWebRemoteControlFeatureGate(false);
    expect(gate.isEnabled()).toBe(false);
    expect(() => gate.assertEnabled()).toThrow(/SPARK_ENABLE_PHONE_REMOTE=1/);
  });
  it("an enabled gate lets calls through", () => {
    const gate = createWebRemoteControlFeatureGate(true);
    expect(gate.isEnabled()).toBe(true);
    expect(() => gate.assertEnabled()).not.toThrow();
  });
});
