import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { copyHighspeedCardImage } from "../src/highspeed/highspeedShare.js";

const src = (p: string) => readFileSync(resolve(__dirname, "../src", p), "utf8");

// Spark item 25: the share card carries no vendor logo or vendor marketing text.
describe("highspeed share card is vendor neutral", () => {
  const metrics = { outputTokens: 1200, durationMs: 20_000, savedDurationMs: 10_000, regularTps: 30, highspeedTps: 60 };
  it("exported image has Spark text, no Z logo, no plan text, no HighSpeed pill", async () => {
    let svg = "";
    await copyHighspeedCardImage(metrics, async (blob) => { svg = await blob.text(); });
    expect(svg).toContain("Made with Spark");
    expect(svg).not.toContain(">Z</text>");
    expect(svg).not.toMatch(/Coding Plan/i);
    expect(svg).not.toContain(">HighSpeed</text>");
  });
  it("dialog uses the Spark logo and has no vendor logo or pill", () => {
    const card = src("highspeed/HighspeedShareNoticeCard.tsx");
    expect(card).toContain("spark-logo.png");
    expect(card).not.toContain("zai-logo");
    expect(card).not.toContain("highspeed-share-dialog__pill");
    expect(src("i18n/locales/en-US.ts")).not.toMatch(/Coding Plan Exclusive/);
  });
  it("no language still carries the vendor badge text", () => {
    for (const l of ["en-US", "ja-JP", "ko-KR", "ru-RU", "zh-CN"]) {
      const line = src(`i18n/locales/${l}.ts`).split("\n").find((x) => x.includes('"globalNotice.highspeed.badge"')) ?? "";
      expect(line).toBeTruthy();
      expect(line).not.toMatch(/Coding Plan|ZCode/);
    }
  });
  it("plumbing stays: vendor asset file and status-tag text are kept, not deleted", () => {
    expect(existsSync(resolve(__dirname, "../src/assets/highspeed/zai-logo.png"))).toBe(true);
    expect(src("i18n/locales/en-US.ts")).toContain('"chat.highspeed.statusTag"');
  });
});
