import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SPARK_PRODUCT_DOCS_AVAILABLE, SPARK_PRODUCT_DOCS_URL } from "../src/lib/productDocs.js";
import { CODING_PLAN_PROVIDER_SPECS } from "../src/settings/model-provider-section/constants.js";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("vendor docs and buy-plan links are hidden", () => {
  it("docs URL is empty (real value)", () => {
    expect(SPARK_PRODUCT_DOCS_URL).toBe("");
    expect(SPARK_PRODUCT_DOCS_AVAILABLE).toBe(false);
  });
  it("no coding plan spec carries a buy-plan URL (real values)", () => {
    expect(CODING_PLAN_PROVIDER_SPECS.length).toBeGreaterThan(0);
    for (const spec of CODING_PLAN_PROVIDER_SPECS) expect(spec.purchaseUrl).toBeUndefined();
  });
  it("the three Docs entries are gated on the flag (source text, weak)", () => {
    expect(src("WorkspaceHelpMenuButton.tsx")).toContain("SPARK_PRODUCT_DOCS_AVAILABLE ?");
    // v67: WindowsCaptionMenuButton.tsx was deleted in the authorized dead-code sweep; the surface is gone.
    expect(existsSync(new URL("../src/WindowsCaptionMenuButton.tsx", import.meta.url))).toBe(false);
    expect(src("quickpick/quickPickCommands.ts")).toContain("if (SPARK_PRODUCT_DOCS_AVAILABLE)");
  });
  it("team plan buy link is dropped (source text, weak)", () => {
    expect(src("settings/model-provider-section/providerFamilyConnectionVisibility.ts")).not.toContain(
      "teamCodingPlanManageUrl",
    );
  });
});
