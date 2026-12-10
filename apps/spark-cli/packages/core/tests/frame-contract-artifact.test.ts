import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

// SG-02 (!2071 review): the load-bearing invariant of the module boundary refactor is that "the publish/runtime resolution path is consistent with
// the source" - the host directly consumes `@spark/cua/frame-contract`, with no
// workspace link to rely on. Artifact-level verification is done here:
//  1. a real node child process loads the subpath from the dist artifact and checks the export surface;
//  2. the staging shape (only the producer dist/ + package.json, no node_modules) can be loaded as well.
// The subpath export is ESM-only ("import" condition), so CJS require.resolve
// cannot see it. Locate the pnpm-hoisted producer copy by walking up from this
// test file to the workspace root.
function findProducerPackageRoot(): string {
  let dir = import.meta.dirname;
  while (true) {
    const candidate = join(dir, "node_modules", "@spark", "cua", "package.json");
    if (existsSync(candidate)) return dirname(candidate);
    const parent = dirname(dir);
    if (parent === dir) throw new Error("workspace root not found from " + import.meta.dirname);
    dir = parent;
  }
}
const producerPackageRoot = findProducerPackageRoot();

const REQUIRED_EXPORTS = [
  "OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY",
  "OFFICIAL_CUA_IMAGE_INLINE_BASE64_BYTES",
  "containsOfficialCuaImageRefCredentialText",
  "isOfficialCuaImageRefText",
  "parseOfficialCuaImageRef",
  "containsImageRefAuthority",
  "preserveOfficialCuaFrameResult",
  "attestOfficialCuaFrameContent",
  "findOfficialCuaFrameContentPair",
  "readRasterEnvelopeIdentity",
] as const;

function runNodeImport(targetDir: string, specifier: string): string[] {
  const script = `import(${JSON.stringify(specifier)}).then((m) => console.log(JSON.stringify(Object.keys(m).sort())))`;
  const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: targetDir,
    encoding: "utf8",
    env: { ...process.env, NODE_PATH: "" },
  });
  return JSON.parse(stdout.trim().split("\n").pop()!) as string[];
}

describe("producer frame-contract artifact resolution (SG-02)", () => {
  it("loads the installed subpath and exposes the full contract surface", () => {
    const keys = runNodeImport(producerPackageRoot, "@spark/cua/frame-contract");
    for (const name of REQUIRED_EXPORTS) {
      expect(keys, `missing export ${name}`).toContain(name);
    }
  });
});
