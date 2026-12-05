import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Source-text checks (weak: they prove the text, not that the installers behave on Windows).
const base = new URL("../../../apps/spark-cli/packages/", import.meta.url);
const setups = [
  "documents-plugin/skills/docx/env_setup",
  "pdf-plugin/skills/pdf/env_setup",
  "spreadsheets-plugin/skills/xlsx/env_setup",
];
const read = (p: string) => readFileSync(new URL(p, base), "utf8");

describe("office setup scripts and guides", () => {
  for (const dir of setups) {
    it(`${dir}: mirrors never switch off certificate checks`, () => {
      for (const f of ["setup_windows.ps1", "setup_mac_linux.sh", "setup.md"]) {
        expect(read(`${dir}/${f}`)).not.toContain("--trusted-host");
      }
    });
    it(`${dir}: shell mirror line keeps balanced quotes`, () => {
      const line = read(`${dir}/setup_mac_linux.sh`)
        .split("\n")
        .find((l) => l.includes("PIP_MIRROR_ARGS=")) ?? "";
      expect((line.match(/"/g) ?? []).length % 2).toBe(0);
    });
  }
  it("docx and pdf guides tell the agent the vendor font CDN is off by default", () => {
    for (const dir of setups.slice(0, 2)) {
      expect(read(`${dir}/setup.md`)).toContain("font CDN below belongs to the model vendor");
    }
  });
});
