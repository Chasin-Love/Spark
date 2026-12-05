import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SPARK_LOGO_DOTS } from "../src/components/ai-elements/spark-logo-dots";
import {
  YANG_TONE,
  YIN_TONE,
  YIN_YANG_DOTS,
  loaderFrame,
  loaderMorph,
  staticLoaderDots,
  ORB_POINT_COUNT,
  LOADER_CYCLE_MS,
} from "../src/components/ai-elements/chat-loading-yinyang";

function still_light() {
  const still = staticLoaderDots();
  const lightIds: number[] = [];
  const darkIds: number[] = [];
  still.forEach((s, i) => {
    if (s[3] > 0.55) lightIds.push(i);
    else if (s[3] > 0) darkIds.push(i);
  });
  return { lightIds, darkIds };
}
const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("Spark loader and brand marks", () => {
  it("yin-yang dots fit the 20x20 slot, are two-toned, and fit the 240-dot sphere", () => {
    expect(YIN_YANG_DOTS.length).toBeGreaterThan(180);
    expect(YIN_YANG_DOTS.length).toBeLessThanOrEqual(ORB_POINT_COUNT);
    for (const [x, y] of YIN_YANG_DOTS) expect(Math.hypot(x - 10, y - 10)).toBeLessThanOrEqual(8.81);
    const tones = YIN_YANG_DOTS.map((d) => d[2]);
    // Two clearly separated shading bands (dark half / light half), never the same tone.
    expect(Math.max(...tones.filter((v) => v < 0.6))).toBeLessThan(Math.min(...tones.filter((v) => v >= 0.6)));
    expect(Math.min(...tones)).toBeGreaterThanOrEqual(0.1);
    expect(Math.max(...tones)).toBeLessThanOrEqual(YANG_TONE);
    expect(YIN_TONE).toBeLessThan(YANG_TONE);
    const light = YIN_YANG_DOTS.filter((d) => d[2] >= 0.6).length;
    expect(Math.abs(light / YIN_YANG_DOTS.length - 0.5)).toBeLessThan(0.1);
  });
  it("frame maths: finite everywhere, inside the badge area, within the dot budget, final frame is the yin-yang", () => {
    for (let e = 0; e < LOADER_CYCLE_MS; e += 137) {
      const frame = loaderFrame(e * 3, e);
      expect(frame.length).toBeLessThanOrEqual(250);
      for (const d of frame) {
        for (const v of d) expect(Number.isFinite(v)).toBe(true);
        expect(d[3]).toBeGreaterThanOrEqual(0);
        expect(d[3]).toBeLessThanOrEqual(1);
        expect(Math.hypot(d[0] - 10, d[1] - 10)).toBeLessThan(15);
      }
    }
    expect(loaderMorph(0)).toBe(0);
    expect(loaderMorph(10000)).toBe(1);
    expect(loaderMorph(LOADER_CYCLE_MS - 1)).toBe(0);
    const still = staticLoaderDots();
    expect(still).toHaveLength(ORB_POINT_COUNT);
    const end = loaderFrame(0, 10200);
    still.forEach((s, i) => {
      if (s[3] > 0) expect(Math.hypot(end[i][0] - s[0], end[i][1] - s[1])).toBeLessThan(0.3);
    });
  });
  it("story: quiet start, a burst, light and dark camps that approach and recoil, then the yin-yang", () => {
    const lit = (e: number) => loaderFrame(0, e).filter((d) => d[3] > 0.05).length;
    // Void: only a few faint dots.
    expect(lit(300)).toBeLessThan(25);
    expect(Math.max(...loaderFrame(0, 300).map((d) => d[3]))).toBeLessThan(0.35);
    // Storm: many dots, spread widely.
    expect(lit(2600)).toBeGreaterThan(150);
    const spread = loaderFrame(0, 2600).filter((d) => d[3] > 0.05).map((d) => Math.hypot(d[0] - 10, d[1] - 10));
    expect(Math.max(...spread)).toBeGreaterThan(7);
    // Conflict: the light and dark camps' centres move apart and together more than once.
    const light = still_light();
    const gap = (e: number) => {
      const f = loaderFrame(0, e);
      const mean = (ids: number[]) => [ids.reduce((a, i) => a + f[i]![0], 0) / ids.length, ids.reduce((a, i) => a + f[i]![1], 0) / ids.length];
      const l = mean(light.lightIds);
      const d = mean(light.darkIds);
      return Math.hypot(l[0]! - d[0]!, l[1]! - d[1]!);
    };
    const samples: number[] = [];
    for (let e = 3800; e <= 6800; e += 100) samples.push(gap(e));
    let turns = 0;
    for (let i = 2; i < samples.length; i += 1) {
      if ((samples[i]! - samples[i - 1]!) * (samples[i - 1]! - samples[i - 2]!) < 0) turns += 1;
    }
    expect(turns).toBeGreaterThanOrEqual(2);
    expect(Math.max(...samples)).toBeGreaterThan(Math.min(...samples) + 3);
    // Spare sphere dots (no target) are gone once the yin-yang is built; the outline appears last.
    const built = loaderFrame(0, 10200);
    expect(built.filter((d) => d[3] > 0.05).length).toBeGreaterThan(200);
    // Collapse ends back in the void.
    expect(lit(12300)).toBeLessThan(25);
  });
  it("the removed effects are gone (no flash, sweep, turn, rim or pulse ring)", () => {
    const src = read("packages/ui/src/components/ai-elements/chat-loading-yinyang.ts");
    for (const word of ["loaderFinish", "loaderRing", "sweep", "rimRef", "ringRef"]) expect(src).not.toContain(word);
    expect(read("packages/ui/src/components/ai-elements/chat-loading.tsx")).not.toMatch(/rimRef|ringRef|loaderFinish|loaderRing/);
  });
  it("real-logo dot targets are valid and fit the sphere", () => {
    expect(SPARK_LOGO_DOTS.length).toBeGreaterThan(150);
    expect(SPARK_LOGO_DOTS.length).toBeLessThanOrEqual(ORB_POINT_COUNT);
    for (const [x, y, tone] of SPARK_LOGO_DOTS) {
      expect(Math.hypot(x - 10, y - 10)).toBeLessThanOrEqual(8.81);
      expect(tone).toBeGreaterThanOrEqual(0.1);
      expect(tone).toBeLessThanOrEqual(1);
    }
  });
  it("loader uses the yin-yang targets, not the Z points", () => {
    const src = read("packages/ui/src/components/ai-elements/chat-loading.tsx");
    expect(src).toContain("loaderFrame");
    expect(src).not.toContain("ORB_Z_POINTS");
  });
  it("startup screen no longer draws the Z path and shows the Spark logo", () => {
    const html = read("packages/desktop/src/renderer/index.html");
    expect(html).not.toContain("M256 0.130127L102.401 217.732H0");
    expect(html).toContain('class="startup-logo"');
    expect(html).toContain("data:image/png;base64,");
  });
  it("Z.ai and BigModel provider cards use neutral badges", () => {
    const src = read("packages/ui/src/settings/model-provider-section/ProviderLogo.tsx");
    expect(src).not.toContain("model-provider-zai-app.png");
    expect(src).not.toContain("logo-bigmodel.svg");
    expect(src).toContain("model-provider-neutral-zai.svg");
    expect(src).toContain("model-provider-neutral-bigmodel.svg");
  });
});
