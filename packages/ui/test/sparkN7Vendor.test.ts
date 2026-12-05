import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const pk = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(pk, p), "utf8");

describe("N7: vendor-off lines are skipped, not failures", () => {
  it("rpc log says skipped (vendor off) and still logs real failures", () => {
    const s = read("rpc/src/logging-middleware.ts");
    expect(s).toContain("skipped (vendor off)");
    expect(s).toContain("FAIL (");
  });
  it("each known vendor-gate site checks the message", () => {
    for (const f of [
      "desktop/src/main/desktopCommandHandlers.ts",
      "services/src/client-config/clientConfigService.ts",
      "services/src/model-provider/providerRuntime.ts",
      "ui/src/CodingPlanBillingDiscount.tsx",
      "ui/src/v4/useDraftSuggestedPromptItems.ts",
    ]) {
      // The desktop handler keeps the message check in the electron-free vendorOffError.ts helper.
      const text = f.endsWith("desktopCommandHandlers.ts")
        ? read(f) + read("desktop/src/main/vendorOffError.ts")
        : read(f);
      expect(text, f).toContain("vendor endpoints are off");
      expect(text, f).toContain("skipped (vendor off)");
    }
  });
  it("the task index uses the row columns for old meta_json and logs each task once", () => {
    const s = read("services/src/session/taskIndexRepo.ts");
    expect(s).toContain("invalidMetaLogged");
    expect(s).toContain("title: row.title ??");
    expect(s).toContain("createdAt: row.created_at ??");
  });
  it("the dev taskbar id is the new N7 id", () => {
    expect(read("desktop/scripts/desktop-product-identity.mjs")).toContain("dev.spark.app.development.n7");
  });
});

describe("warning cleanup (N7 report lines)", () => {
  it("bug report config logs vendor-off as info", () => {
    const s = read("ui/src/hooks/useVulnerabilityReportUrl.ts");
    expect(s).toContain("Bug report config skipped (vendor off)");
  });
  it("runtime host builds outside the Temp folder", () => {
    const s = read("../scripts/build-windows-runtime-host.mjs");
    expect(s).not.toContain("tmpdir()");
    expect(s).toContain('"node_modules", ".cache"');
  });
});

describe("N6/N7 console warnings", () => {
  it("builtin remote update: vendor-off is not a warning, real errors keep their text", () => {
    const s = read("services/src/model-provider/providerRuntime.ts");
    expect(s).toContain("builtinVendorOff");
    expect(s).toContain("error: builtinReasonText || builtinResult.reason");
  });
  it("cli engine range accepts newer Node than 24.14.0", () => {
    expect(readFileSync(join(pk, "../apps/spark-cli/package.json"), "utf8")).toContain('">=24.14.0"');
  });
});

describe("DEP0190 cleanup", () => {
  it("shell commands are joined into one string, same command line", async () => {
    const mod = await import("../../../scripts/spawn-command.mjs");
    expect(mod.joinForShell("pnpm", ["run", '"a b"'], true)).toEqual(['pnpm run "a b"', []]);
    expect(mod.joinForShell("node", ["x"], undefined)).toEqual(["node", ["x"]]);
  });
});
