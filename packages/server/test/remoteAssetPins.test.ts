import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkAssetFingerprint, describeAssetPinWarning } from "../src/remote/remoteAssetPins.js";

const dir = () => mkdtempSync(join(tmpdir(), "pins-"));
describe("remote helper fingerprints (warn, never block)", () => {
  it("own pinned file: match and mismatch", () => {
    const d = dir();
    const own = join(d, "own.json");
    writeFileSync(own, JSON.stringify({ "glm@1.0.0": "AA" }));
    const base = { componentId: "glm", version: "1.0.0", rememberedFile: join(d, "r.json"), ownPinsFile: own };
    expect(checkAssetFingerprint({ ...base, sha256: "aa" })).toBe("pinned-match");
    const r = checkAssetFingerprint({ ...base, sha256: "bb" });
    expect(r).toBe("pinned-mismatch");
    expect(describeAssetPinWarning(r, "glm", "1.0.0")).toContain("does NOT match");
  });
  it("no own pin: first seen is remembered, then match, then changed warns", () => {
    const d = dir();
    const base = { componentId: "c", version: "2", rememberedFile: join(d, "r.json") };
    expect(checkAssetFingerprint({ ...base, sha256: "aa" })).toBe("first-seen");
    expect(checkAssetFingerprint({ ...base, sha256: "aa" })).toBe("match");
    const r = checkAssetFingerprint({ ...base, sha256: "bb" });
    expect(r).toBe("changed");
    expect(describeAssetPinWarning(r, "c", "2")).toContain("different");
    expect(JSON.parse(readFileSync(base.rememberedFile, "utf8"))).toEqual({ "c@2": "aa" });
  });
  it("match and first-seen produce no warning", () => {
    expect(describeAssetPinWarning("match", "c", "1")).toBeNull();
    expect(describeAssetPinWarning("first-seen", "c", "1")).toBeNull();
  });
  it("installer wires the check in a try/catch", () => {
    const src = readFileSync(join(import.meta.dirname, "../src/remote/remoteAssetInstaller.ts"), "utf8");
    expect(src).toContain("checkAssetFingerprint(");
    expect(src).toContain("never stops a download");
  });
});
