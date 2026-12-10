import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Source-text check (weak: it proves the guard is written, not that the menu stays hidden at run time).
describe("Rewards menu item (vendor rewards page)", () => {
  it("is only rendered when the vendor UI switch is on", () => {
    const src = readFileSync(new URL("../src/WorkspaceSidebarFooter.tsx", import.meta.url), "utf8");
    const at = src.indexOf('data-testid="rewards-menu-item"');
    expect(at).toBeGreaterThan(0);
    const before = src.slice(Math.max(0, at - 220), at);
    expect(before).toContain("VENDOR_UI_ENABLED && user");
  });
});
