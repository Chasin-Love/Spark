import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  hostMatchesSites,
  normalizeImportSites,
  originMatchesSites,
} from "../src/main/chromeImportSiteFilter";

const read = (p: string) => readFileSync(new URL(`../src/main/${p}`, import.meta.url), "utf8");

describe("chrome import site filter (#45c)", () => {
  it("cleans typed sites and drops junk", () => {
    expect(
      normalizeImportSites([" https://GitHub.com/a/b ", "*.google.com", ".x.org:8080", "bad host!", 5, ""]),
    ).toEqual(["github.com", "google.com", "x.org"]);
    expect(normalizeImportSites(undefined)).toEqual([]);
  });
  it("matches hosts and subdomains only", () => {
    const sites = ["github.com"];
    expect(hostMatchesSites(".github.com", sites)).toBe(true);
    expect(hostMatchesSites("api.github.com", sites)).toBe(true);
    expect(hostMatchesSites("evilgithub.com", sites)).toBe(false);
    expect(hostMatchesSites("github.com.evil.io", sites)).toBe(false);
    expect(hostMatchesSites("anything.com", [])).toBe(true);
  });
  it("matches origins", () => {
    expect(originMatchesSites("https://app.github.com:8443", ["github.com"])).toBe(true);
    expect(originMatchesSites("https://other.com", ["github.com"])).toBe(false);
    expect(originMatchesSites("not a url", ["github.com"])).toBe(false);
  });
  it("is wired into cookies, site data and the IPC handler", () => {
    expect(read("chromeCookieManager.ts")).toContain("hostMatchesSites(");
    expect(read("chromeLocalStorageManager.ts")).toContain("originMatchesSites(origin");
    expect(read("browserDataManager.ts")).toContain("sites: options.sites");
    expect(read("desktopBrowserDataIpc.ts")).toContain("normalizeImportSites(requested?.sites)");
  });
});
