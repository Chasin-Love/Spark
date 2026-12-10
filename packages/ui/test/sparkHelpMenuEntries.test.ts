import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SPARK_FEEDBACK_AVAILABLE } from "../src/lib/productDocs.js";

const menu = readFileSync(resolve(__dirname, "../src/WorkspaceHelpMenuButton.tsx"), "utf8");

describe("Help menu shows only entries that work in Spark", () => {
  it("feedback flag is off (real value)", () => {
    expect(SPARK_FEEDBACK_AVAILABLE).toBe(false);
  });
  it("community, issue, feature entries are behind the flag (source text, weak)", () => {
    const flagAt = menu.indexOf("SPARK_FEEDBACK_AVAILABLE ?");
    expect(flagAt).toBeGreaterThan(0);
    for (const key of ["handleOpenCommunity}", "helpMenuActions.openIssueReport", "onSelect={openFeatureRequest}"]) {
      expect(menu.indexOf(key)).toBeGreaterThan(flagAt);
    }
  });
  it("local entries stay (source text, weak)", () => {
    for (const key of ["helpMenuActions.exportLogs", "handleCopyDeviceMid", "handleOpenResourceManager", "handleShowAbout"]) {
      expect(menu).toContain(key);
    }
  });
  it("caption menu and quick-pick also hide them (source text, weak)", () => {
    // v67: WindowsCaptionMenuButton.tsx was deleted in the authorized dead-code sweep;
    // the surface is gone, so nothing there can show a dead entry.
    expect(existsSync(resolve(__dirname, "../src/WindowsCaptionMenuButton.tsx"))).toBe(false);
    const qp = readFileSync(resolve(__dirname, "../src/quickpick/quickPickCommands.ts"), "utf8");
    expect(qp).toContain("if (SPARK_FEEDBACK_AVAILABLE) commands.push");
    expect(qp).toContain("SPARK_FEEDBACK_AVAILABLE && canOpenCommunity");
  });
  it("no leftover divider at the top when the entries above it are hidden (source text, weak)", () => {
    const at = menu.indexOf("<DropdownMenuSeparator");
    expect(at).toBeGreaterThan(0);
    const before = menu.slice(Math.max(0, at - 120), at);
    expect(before).toContain("SPARK_PRODUCT_DOCS_AVAILABLE || SPARK_FEEDBACK_AVAILABLE");
    expect(menu.match(/<DropdownMenuSeparator/g)?.length).toBe(1);
  });
});
