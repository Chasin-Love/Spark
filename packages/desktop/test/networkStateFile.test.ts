import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeNetworkStateFile } from "../src/main/networkStateFile.js";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("network-state.txt (v135)", () => {
  it("writes the file into the config dir and logs the same text", () => {
    const dir = mkdtempSync(join(tmpdir(), "spark-ns-")); dirs.push(dir);
    const logs: string[] = [];
    const file = writeNetworkStateFile({
      configDir: join(dir, "v2"), env: {}, telemetryEndpointInjected: false,
      logger: { info: (...a) => logs.push(a.join(" ")), warn: () => {} },
    });
    expect(file).toBe(join(dir, "v2", "network-state.txt"));
    const text = readFileSync(file!, "utf8");
    expect(text).toContain("All outbound switches are off");
    expect(logs.join("\n")).toContain("vendor servers");
    expect(readdirSync(join(dir, "v2"))).toEqual(["network-state.txt"]);
  });
  it("shows a WARNING in the file when a switch is on", () => {
    const dir = mkdtempSync(join(tmpdir(), "spark-ns-")); dirs.push(dir);
    const file = writeNetworkStateFile({ configDir: dir, env: { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" }, telemetryEndpointInjected: false });
    expect(readFileSync(file!, "utf8")).toContain("WARNING");
  });
  it("returns undefined and does not throw when the folder cannot be created", () => {
    const warnings: unknown[] = [];
    const bad = join(tmpdir(), "spark-ns-file-" + Date.now());
    require("node:fs").writeFileSync(bad, "x"); dirs.push(bad);
    const out = writeNetworkStateFile({ configDir: join(bad, "sub"), env: {}, telemetryEndpointInjected: false, logger: { info: () => {}, warn: (...a) => warnings.push(a) } });
    expect(out).toBeUndefined();
    expect(warnings.length).toBe(1);
  });
  it("main start-up calls it before the updater block", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../src/main/index.ts"), "utf8");
    const a = src.indexOf("writeNetworkStateFile({");
    const b = src.indexOf("void initAutoUpdater({");
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(b);
  });
});
