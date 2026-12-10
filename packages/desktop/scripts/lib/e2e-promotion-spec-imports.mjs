import { readFileSync, writeFileSync } from "node:fs";

export function rewriteFormalSpecImports(specPath) {
  const original = readFileSync(specPath, "utf8");
  // Bug root cause: a pending spec has two more directory levels than a formal spec, and rewriting only helpers/pages would make
  // the case-local file fixture drift to packages/desktop/fixtures after promotion and hit ENOENT at runtime.
  const rewritten = original.replace(
    /(?:\.\.\/){3,}(?=(?:helpers|pages|bots|fixtures)\/)/gu,
    (prefix) => prefix.slice(6),
  );
  if (rewritten !== original) {
    writeFileSync(specPath, rewritten, "utf8");
  }
}
