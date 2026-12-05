// Makes sure every workspace dependency resolves to the local package folder.
// Safe to run again. Only touches links (junctions); never real folders.
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(process.argv[2] || ".");
const globs = ["apps/dev-docs", "packages/*", "apps/spark-cli", "apps/spark-cli/packages/*", "apps/spark-cli/tools/*", "apps/*"];
const dirs = new Set();
for (const g of globs) {
  if (g.endsWith("/*")) {
    const base = path.join(root, g.slice(0, -2));
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { withFileTypes: true })) if (e.isDirectory()) dirs.add(path.join(base, e.name));
  } else dirs.add(path.join(root, g));
}
dirs.add(root);
const pkgs = new Map();
for (const d of dirs) {
  const f = path.join(d, "package.json");
  if (!fs.existsSync(f)) continue;
  try { const j = JSON.parse(fs.readFileSync(f, "utf8")); if (j.name) pkgs.set(j.name, { dir: d, json: j }); } catch {}
}
let made = 0, ok = 0, skipped = 0;
for (const [, p] of pkgs) {
  const deps = { ...(p.json.dependencies || {}), ...(p.json.devDependencies || {}), ...(p.json.optionalDependencies || {}) };
  for (const [name, spec] of Object.entries(deps)) {
    if (!String(spec).startsWith("workspace:")) continue;
    const t = pkgs.get(name);
    if (!t) { console.log("  no workspace package named", name, "(needed by", p.json.name + ")"); continue; }
    const link = path.join(p.dir, "node_modules", ...name.split("/"));
    let st = null;
    try { st = fs.lstatSync(link); } catch {}
    if (st) {
      let good = false;
      try { good = fs.realpathSync(link) === fs.realpathSync(t.dir); } catch {}
      if (good) { ok++; continue; }
      if (!st.isSymbolicLink()) { console.log("  left alone (real folder):", path.relative(root, link)); skipped++; continue; }
      fs.rmSync(link, { force: true, recursive: false });
    }
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(t.dir, link, process.platform === "win32" ? "junction" : "dir");
    console.log("  linked", path.relative(root, link), "->", path.relative(root, t.dir));
    made++;
  }
}
console.log(`relink: ${ok} fine, ${made} created or repaired, ${skipped} left alone`);
