import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Source-level guard. The behaviour (real PDF written, metadata read back) was also run with pypdf, see proof 7az10.
const PKG = join(__dirname, "../../../apps/spark-cli/packages");
const pdfPy = readFileSync(join(PKG, "pdf-plugin/skills/pdf/scripts/pdf.py"), "utf8");
const vizSkill = readFileSync(join(PKG, "visualize-plugin/skills/visualize/SKILL.md"), "utf8");

describe("PDF skill does not stamp the vendor into the user's PDFs", () => {
  const brand = pdfPy.slice(pdfPy.indexOf('@cmd("meta.brand")'), pdfPy.indexOf('@cmd("meta.brand")') + 2600);
  it("meta.brand writes Spark as Author, Creator and Producer", () => {
    expect(brand).toContain("'/Author': 'Spark'");
    expect(brand).toContain("'/Creator': 'Spark'");
    expect(brand).toContain("'/Producer': 'Spark'");
  });
  it("no Z.ai text is left in the metadata block or its printed lines", () => {
    expect(brand).not.toMatch(/z\.ai/i);
  });
  it("the command name meta.brand is unchanged (identifier)", () => {
    expect(pdfPy).toContain('@cmd("meta.brand")');
  });
});

describe("visualize skill text matches the gated CSP", () => {
  it("the allowed-origins line no longer names the vendor host", () => {
    const line = vizSkill.split("\n").find((l) => l.includes("The CSP allows only")) ?? "";
    expect(line).toContain("fonts.bunny.net");
    expect(line).not.toContain("zcode.z.ai");
  });
});
