import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openPackage } from "./ooxml.ts";

async function zipOf(text: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("big.xml", text, { compression: "DEFLATE" });
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

describe("openPackage actual-size cap", () => {
  it("reads a normal part", async () => {
    const zip = new JSZip();
    zip.file("a.xml", "<a>héllo</a>");
    const pkg = await openPackage(await zip.generateAsync({ type: "uint8array" }), "t.docx");
    expect(await pkg.text("a.xml")).toBe("<a>héllo</a>");
  });

  it("stops inflating when real bytes exceed the cap even if the declared size is understated", async () => {
    const bytes = await zipOf("a".repeat(200_000));
    // Forge the central directory's uncompressed size, as a crafted file would.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let patched = 0;
    for (let i = 0; i < bytes.length - 28; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 10, true);
        patched++;
      }
    }
    expect(patched).toBe(1);
    const pkg = await openPackage(bytes, "bomb.docx", 50_000);
    await expect(pkg.text("big.xml")).rejects.toThrow(/expands to more than/);
  });
});
