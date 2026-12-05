// After packing, rewrite all four entries' exports to type-only (docs/plugins/extension-host.md §17.9).
// Why: when rollup emits a cross-chunk `export { f as ExtensionError } from './chunk.js'` it omits `type`;
// ExtensionError is a class, so `new ExtensionError()` outside the package compiles but fails at runtime -- the package ships no JS.
// The type package has only types, so every export in its entries may be type-only.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const ENTRIES = ["index", "manifest", "sessions", "protocol-v4"];
// One export per line: `export { a as A, type B } from './x.js';` or `export { A, type B };`
const EXPORT_LINE = /^export \{ ([^}]*) \}( from '[^']+')?;$/gm;

for (const entry of ENTRIES) {
  const file = join(DIST, `${entry}.d.ts`);
  const source = await readFile(file, "utf8");
  const next = source.replace(EXPORT_LINE, (_line, names, from = "") => {
    const plain = names
      .split(",")
      .map((name) => name.trim().replace(/^type /, ""))
      .join(", ");
    return `export type { ${plain} }${from};`;
  });
  if (/^export (?!type \{)/m.test(next)) {
    throw new Error(`${entry}.d.ts still has a non-type export`);
  }
  await writeFile(file, next);
}
