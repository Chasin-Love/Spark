import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveShareDownloadUrl } from "../src/share/shareDownloadUrl.js";

const page = readFileSync(join(__dirname, "../src/share/ConversationShareLandingPage.tsx"), "utf8");

describe("share page download link stays behind the vendor master switch", () => {
  it("flag unset or not exactly 1: no vendor URL", () => {
    expect(resolveShareDownloadUrl(undefined)).toBe("");
    expect(resolveShareDownloadUrl({})).toBe("");
    for (const v of ["0", "true", "", "yes"])
      expect(resolveShareDownloadUrl({ VITE_SPARK_ALLOW_VENDOR_ENDPOINTS: v })).toBe("");
  });
  it("RISK DOCUMENTED: with VITE_SPARK_ALLOW_VENDOR_ENDPOINTS=1 the vendor home page is the link", () => {
    expect(resolveShareDownloadUrl({ VITE_SPARK_ALLOW_VENDOR_ENDPOINTS: " 1 " })).toBe("https://zcode.z.ai");
  });
  it("the page no longer hard-codes the vendor host", () => {
    expect(page).not.toMatch(/https:\/\/zcode\.z\.ai/);
    expect(page).toContain("resolveShareDownloadUrl(import.meta.env)");
  });
  it("with no URL the download link is hidden and the not-found link falls back to /", () => {
    expect(page).toContain("{SPARK_DOWNLOAD_URL ? (");
    expect(page).toContain('href={SPARK_DOWNLOAD_URL || "/"}');
  });
});
