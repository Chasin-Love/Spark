import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Source-text check (weak): proves the locale text, not what the share card renders.
const dir = new URL("../src/i18n/locales/", import.meta.url);
describe("locale strings carry no vendor link", () => {
  for (const f of ["zh-CN", "ja-JP", "ko-KR", "ru-RU", "en-US"]) {
    it(`${f}: no zcode.z.ai or bigmodel URL`, () => {
      const t = readFileSync(new URL(`${f}.ts`, dir), "utf8");
      expect(t).not.toMatch(/zcode\.z\.ai|open\.bigmodel\.cn/);
    });
  }
});
