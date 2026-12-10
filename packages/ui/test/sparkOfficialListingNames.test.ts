import { describe, expect, it } from "vitest";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../../../apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.js";

// English store text the user sees (name, example prompts) must say Spark, not Forge.
// zh-CN and other locales are not touched on purpose.
describe("official plugin store names are Spark in English", () => {
  const listings = OFFICIAL_PLUGIN_DEFINITIONS.map((d) => ({ name: d.name, listing: d.listing })).filter((d) => d.listing);
  it("has listings to check", () => expect(listings.length).toBeGreaterThan(5));
  it("no English displayName contains Forge", () => {
    for (const { name, listing } of listings) {
      expect(listing?.displayName ?? "", name).not.toMatch(/forge/i);
    }
  });
  it("no English example prompt contains Forge", () => {
    for (const { name, listing } of listings) {
      for (const p of listing?.examplePrompts ?? []) expect(p, name).not.toMatch(/forge/i);
    }
  });
  it("Guide carries the Spark name and Sites is gone", () => {
    const by = (n: string) => listings.find((l) => l.name === n)?.listing?.displayName;
    expect(by("forge-site")).toBeUndefined();
    expect(by("forge-guide")).toBe("Spark Guide");
  });
});
