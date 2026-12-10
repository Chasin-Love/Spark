import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSetupTimeLimitSetting, resolveSetupTimeLimitMs } from "../src/remote/remoteSetupTimeLimit.js";
import { isVendorEngineEnabled } from "../../../scripts/vendorEngineGate.mjs";

function home(json?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "spark-p3-"));
  if (json !== undefined) {
    mkdirSync(join(dir, ".spark", "v2"), { recursive: true });
    writeFileSync(join(dir, ".spark", "v2", "setting.json"), JSON.stringify(json));
  }
  return dir;
}

describe("setup time limit setting", () => {
  it("is off by default and for 0", () => {
    expect(readSetupTimeLimitSetting(home())).toBeNull();
    expect(readSetupTimeLimitSetting(home({ remoteSetupTimeLimitMinutes: 0 }))).toBeNull();
    expect(resolveSetupTimeLimitMs({}, null)).toBeNull();
  });
  it("uses the Settings value, and the env value wins", () => {
    expect(readSetupTimeLimitSetting(home({ remoteSetupTimeLimitMinutes: 15 }))).toBe(15);
    expect(resolveSetupTimeLimitMs({}, 15)).toBe(15 * 60_000);
    expect(resolveSetupTimeLimitMs({ SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES: "5" }, 15)).toBe(5 * 60_000);
  });
  it("ignores broken values and files", () => {
    expect(readSetupTimeLimitSetting(home({ remoteSetupTimeLimitMinutes: "x" }))).toBeNull();
    expect(readSetupTimeLimitSetting(home({ remoteSetupTimeLimitMinutes: -3 }))).toBeNull();
    const d = home();
    mkdirSync(join(d, ".spark", "v2"), { recursive: true });
    writeFileSync(join(d, ".spark", "v2", "setting.json"), "{not json");
    expect(readSetupTimeLimitSetting(d)).toBeNull();
  });
});

describe("vendor engine download gate", () => {
  it("is OFF by default", () => {
    expect(isVendorEngineEnabled({ env: {}, homeDir: home() })).toBe(false);
    expect(isVendorEngineEnabled({ env: {}, homeDir: home({ vendorEngineEnabled: false }) })).toBe(false);
  });
  it("is ON only when the setting or SPARK_VENDOR_ENGINE=1 says so", () => {
    expect(isVendorEngineEnabled({ env: {}, homeDir: home({ vendorEngineEnabled: true }) })).toBe(true);
    expect(isVendorEngineEnabled({ env: { SPARK_VENDOR_ENGINE: "1" }, homeDir: home() })).toBe(true);
    expect(isVendorEngineEnabled({ env: { SPARK_VENDOR_ENGINE: "0" }, homeDir: home() })).toBe(false);
  });
});
