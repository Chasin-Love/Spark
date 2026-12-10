import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const desktop = join(import.meta.dirname, "..");

// v142: the build-time half of the private update check and the per-user installer pin (his decision 4).
describe("v142 build wiring", () => {
  it("the Windows installer is per-user, never machine-wide", () => {
    const config = readFileSync(join(desktop, "electron-builder.config.js"), "utf8");
    expect(config).toContain("perMachine: false");
  });
  it("the main bundle bakes repo, token and delivery id from the build machine's environment only", () => {
    const tsup = readFileSync(join(desktop, "tsup.config.ts"), "utf8");
    expect(tsup).toContain("__SPARK_PRIVATE_UPDATE_REPO__");
    expect(tsup).toContain("__SPARK_PRIVATE_UPDATE_TOKEN__");
    expect(tsup).toContain("__SPARK_DELIVERY_ID__");
    expect(tsup).toContain("SPARK_PRIVATE_UPDATE_REPO");
    expect(tsup).toContain("SPARK_PRIVATE_UPDATE_TOKEN");
  });
  it("main declares the baked defines and starts the check fire-and-forget after the window", () => {
    const main = readFileSync(join(desktop, "src", "main", "index.ts"), "utf8");
    expect(main).toContain("declare const __SPARK_PRIVATE_UPDATE_TOKEN__");
    expect(main).toContain("startPrivateUpdateCheckOnce();");
    expect(main).toContain('"Download now", "Install later"');
  });
});
