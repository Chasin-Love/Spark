import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Source-level guard (no render). It reads the real files, so it fails if the gate is removed.
const SRC = join(__dirname, "../src");
const PROVIDER = join(SRC, "components/marketing-touch/MarketingTouchProvider.tsx");
const read = (p: string) => readFileSync(p, "utf8");
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
};

describe("vendor-endpoints master switch keeps the marketing runtime off", () => {
  const src = read(PROVIDER);
  const createRuntime = src.slice(src.indexOf("const createRuntime = useCallback"));

  it("createRuntime returns null when VITE_SPARK_ALLOW_VENDOR_ENDPOINTS is not exactly 1", () => {
    expect(createRuntime).toMatch(
      /if \(import\.meta\.env\?\.VITE_SPARK_ALLOW_VENDOR_ENDPOINTS !== "1"\) return null;/,
    );
  });

  it("the gate comes before the first use of the marketing service or controller", () => {
    const gate = createRuntime.indexOf("VITE_SPARK_ALLOW_VENDOR_ENDPOINTS");
    const firstQuery = createRuntime.indexOf("service.query");
    const controller = createRuntime.indexOf("createMarketingTouchController(");
    const poller = createRuntime.indexOf("createMarketingTouchPoller(");
    expect(gate).toBeGreaterThan(-1);
    for (const at of [firstQuery, controller, poller]) {
      expect(at).toBeGreaterThan(-1);
      expect(gate).toBeLessThan(at);
    }
  });

  it("only the gated provider creates the controller or poller; nothing else in ui/src does", () => {
    const users = walk(SRC)
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /createMarketingTouch(Controller|Poller)\(/.test(read(f)))
      .map((f) => f.slice(SRC.length + 1).replaceAll("\\", "/"));
    expect(users.sort()).toEqual([
      "components/marketing-touch/MarketingTouchProvider.tsx",
      "components/marketing-touch/marketingTouchController.ts",
      "components/marketing-touch/marketingTouchPoller.ts",
      // type-only example of the contract, imported by nothing
      "marketing-touch-contract/contract.example.ts",
    ]);
  });

  it("no other file calls marketingTouchService query or report", () => {
    const users = walk(SRC)
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /marketingTouchService/.test(read(f)))
      .map((f) => f.slice(SRC.length + 1).replaceAll("\\", "/"));
    expect(users).toEqual(["components/marketing-touch/MarketingTouchProvider.tsx"]);
  });

  it("RISK DOCUMENTED: building with VITE_SPARK_ALLOW_VENDOR_ENDPOINTS=1 turns on vendor polling, banners, promo and plan-claim", () => {
    // With the flag on, the same createRuntime builds a poller that queries the vendor marketing
    // service and can run open_url and claim_zcode_plan actions. Spark builds must never set it.
    expect(createRuntime).toContain("createMarketingTouchPoller(");
    expect(src).toContain("claimManualPlan");
    expect(src).toContain("openExternal(action.args.url)");
  });
});
