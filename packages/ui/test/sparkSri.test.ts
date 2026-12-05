import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
const base = new URL("../../../apps/spark-cli/packages/", import.meta.url);
describe("47m remote scripts carry integrity hashes; plugin runtime assets stay local", () => {
  // 7az40: visualize.html runtime scripts were vendored locally (no third-party
  // fetch at card render time). Pin that: zero remote script tags, and every
  // local vendor script it loads must exist on disk and match vendor/manifest.json sha256.
  it("visualize-plugin/skills/visualize/assets/visualize.html", () => {
    const html = readFileSync(new URL("visualize-plugin/skills/visualize/assets/visualize.html", base), "utf8");
    const remote = html.match(/<script[^>]*src="https?:\/\/[^"]+"[^>]*>/g) ?? [];
    expect(remote, "visualize cards must not fetch scripts from any CDN").toEqual([]);
    const local = [...html.matchAll(/<script[^>]*src="(vendor\/[^"]+)"[^>]*>/g)].map((m) => m[1]);
    expect(local.length).toBeGreaterThan(0);
    const manifest = JSON.parse(readFileSync(new URL("visualize-plugin/skills/visualize/assets/vendor/manifest.json", base), "utf8"));
    for (const rel of local) {
      const p = new URL(`visualize-plugin/skills/visualize/assets/${rel}`, base);
      expect(existsSync(p), `${rel} must ship inside the plugin`).toBe(true);
      const entry = (manifest.resources ?? []).find((r: any) => r.file === rel.replace(/^vendor\//, ""));
      expect(entry, `${rel} must be pinned in vendor/manifest.json`).toBeTruthy();
      const sha = createHash("sha256").update(readFileSync(p)).digest("hex");
      expect(sha).toBe(entry.sha256);
    }
  });
  // Instruction docs (SKILL.md skeletons) may still show CDN tags; any remote
  // script tag anywhere in these files must carry an SRI integrity hash.
  for (const f of ["visualize-plugin/skills/visualize/SKILL.md", "design-plugin/skills/design/design-resources/design-skeletons/hyperframes/SKILL.md"]) {
    it(f, () => {
      const tags = readFileSync(new URL(f, base), "utf8").match(/<script[^>]*src="https?:\/\/[^"]+"[^>]*>/g) ?? [];
      expect(tags.length).toBeGreaterThan(0);
      for (const t of tags) expect(t).toContain("integrity=\"sha384-");
    });
  }
});
