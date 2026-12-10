import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Guard for 7az38: the upstream ai-elements persona component was dead code whose
// animation sources pointed at third-party blob storage. It is removed; this test
// fails if the file, an importer, or any .riv/blob-storage URL ever comes back.
const srcDir = new URL("../src/", import.meta.url).pathname;

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      yield* walk(path);
    } else if (/\.(ts|tsx|js|jsx|json|html)$/.test(entry)) {
      yield path;
    }
  }
}

describe("removed dead persona component stays out", () => {
  it("persona.tsx does not exist", () => {
    expect(existsSync(join(srcDir, "components/ai-elements/persona.tsx"))).toBe(false);
  });
  it("no source file imports ai-elements/persona", () => {
    const offenders: string[] = [];
    for (const path of walk(srcDir)) {
      if (/ai-elements\/persona([."'/]|$)/.test(readFileSync(path, "utf8"))) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
  it("no remote .riv animation or blob-storage URL anywhere in ui src", () => {
    const offenders: string[] = [];
    for (const path of walk(srcDir)) {
      const text = readFileSync(path, "utf8");
      if (/https?:\/\/[^"'\s]*\.riv\b/.test(text) || text.includes("blob.vercel-storage.com"))
        offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});
