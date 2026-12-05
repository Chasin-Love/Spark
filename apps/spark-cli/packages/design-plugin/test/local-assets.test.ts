import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const res = resolve(import.meta.dirname, "../skills/design/design-resources");
function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".html")) out.push(p);
  }
  return out;
}

describe("44 fonts and scripts are local", () => {
  const pages = walk(res);
  it("no skeleton page loads fonts or Chart.js or GSAP from the internet", () => {
    for (const f of pages) {
      const t = readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
      expect(t, f).not.toMatch(/cdn\.jsdelivr\.net\/npm\/(chart\.js|gsap)/);
    }
  });
  it("every local fonts.css and script link points at a real file", () => {
    let n = 0;
    for (const f of pages) {
      const t = readFileSync(f, "utf8");
      for (const m of t.matchAll(/(?:href|src)="([^"]*(?:fonts\/fonts\.css|scripts\/[\w.]+\.js))"/g)) {
        n++;
        expect(existsSync(resolve(dirname(f), m[1]!)), `${f} -> ${m[1]}`).toBe(true);
      }
    }
    expect(n).toBeGreaterThan(40);
  });
  it("fonts.css uses only local files that exist", () => {
    const css = readFileSync(join(res, "fonts/fonts.css"), "utf8");
    expect(css).not.toContain("https://");
    const urls = [...css.matchAll(/url\((files\/[\w.]+\.woff2)\)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(100);
    for (const u of urls) expect(statSync(join(res, "fonts", u)).size, u).toBeGreaterThan(1000);
  });
  it("Chinese fonts (Noto Sans SC and Noto Serif SC, 400 and 700) are local, licensed and complete", () => {
    const fontsCss = readFileSync(join(res, "fonts/fonts.css"), "utf8");
    expect(fontsCss).toContain("@import url(fonts-sc.css);");
    const css = readFileSync(join(res, "fonts/fonts-sc.css"), "utf8");
    expect(css).not.toContain("https://");
    for (const fam of ["Noto Sans SC", "Noto Serif SC"]) {
      for (const w of [400, 700]) {
        expect(css, `${fam} ${w}`).toMatch(new RegExp(`font-family: '${fam}';\\s+font-style: normal;\\s+font-weight: ${w};`));
      }
    }
    const urls = [...css.matchAll(/url\((files-sc\/[\w.-]+\.woff2)\)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(300);
    for (const u of urls) expect(statSync(join(res, "fonts", u)).size, u).toBeGreaterThan(500);
    for (const f of ["OFL-Noto-Sans-SC.txt", "OFL-Noto-Serif-SC.txt"]) {
      expect(readFileSync(join(res, "fonts/files-sc", f), "utf8")).toContain("SIL Open Font License");
    }
  });
  it("the deck composer only adds web fonts when SPARK_ALLOW_WEB_FONTS=1", () => {
    const t = readFileSync(join(res, "design-skeletons/open-design-landing-deck/scripts/compose.ts"), "utf8");
    expect(t.indexOf("SPARK_ALLOW_WEB_FONTS")).toBeLessThan(t.indexOf("fonts.googleapis.com"));
  });
});
