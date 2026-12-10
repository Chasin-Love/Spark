import { describe, expect, it } from "vitest";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createOffPeakMockStripPlugin, shouldStripOffPeakMockGateway } from "../tsup.config";

const entry = resolve(__dirname, "../../services/src/session/offPeakRuntimeModel.ts");
async function bundle(strip: boolean): Promise<string> {
  const r = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    packages: "external",
    plugins: strip ? [createOffPeakMockStripPlugin()] : [],
  });
  return r.outputFiles[0]!.text;
}

describe("47e off-peak test gateway is not in production builds", () => {
  it("strips only for production builds that are not E2E builds", () => {
    expect(shouldStripOffPeakMockGateway({ NODE_ENV: "production" })).toBe(true);
    expect(shouldStripOffPeakMockGateway({ NODE_ENV: "production", VITE_SPARK_E2E_STORE_BRIDGE: "1" })).toBe(false);
    expect(shouldStripOffPeakMockGateway({ NODE_ENV: "development" })).toBe(false);
  });
  it("a stripped bundle has no gateway code and cannot start one", async () => {
    const out = await bundle(true);
    expect(out).not.toContain("45197");
    expect(out).not.toContain("mock gateway listening");
    expect(out).toContain("not part of this build");
  });
  it("an unstripped (E2E/dev) bundle keeps the gateway", async () => {
    const out = await bundle(false);
    expect(out).toContain("mock gateway listening");
  });
});
