// Puts the Spark icon (and the name "Spark") into the dev copy of electron.exe so the
// Windows taskbar, Alt-Tab and Task Manager stop showing the Electron atom.
// Touches ONLY the exe path you give it. Keeps a backup next to it. Safe to run twice.
// Usage: node scripts/apply-dev-electron-icon.mjs <electron.exe> <icon.ico> [--check]
//    or: node scripts/apply-dev-electron-icon.mjs --tree <folder> <icon.ico> [--check]
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

let [exePath, icoPath, flag] = process.argv.slice(2);
// "--tree <folder> <icon.ico> [--check]": find electron.exe inside that folder's node_modules (never outside it).
if (exePath === "--tree") {
  const root = icoPath;
  flag = process.argv[5];
  icoPath = process.argv[4];
  const dirs = [join(root, "node_modules", "electron", "dist")];
  try {
    for (const n of readdirSync(join(root, "node_modules", ".pnpm"))) {
      if (n.startsWith("electron@")) dirs.push(join(root, "node_modules", ".pnpm", n, "node_modules", "electron", "dist"));
    }
  } catch {}
  exePath = dirs.map((d) => join(d, "electron.exe")).find((p) => existsSync(p));
  if (!exePath) {
    console.log("[electron-icon] electron.exe not found inside " + root + "; nothing changed");
    process.exit(3);
  }
}
if (!exePath || !icoPath || !existsSync(exePath) || !existsSync(icoPath)) {
  console.error("[electron-icon] usage: node apply-dev-electron-icon.mjs <electron.exe> <icon.ico> [--check]");
  process.exit(2);
}
const require = createRequire(import.meta.url);
const ResEdit = require("resedit");
const { NtExecutable, NtExecutableResource, Data, Resource } = ResEdit;

function load() {
  const exe = NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
  return { exe, res: NtExecutableResource.from(exe) };
}
const icoFile = Data.IconFile.from(readFileSync(icoPath));
const icons = icoFile.icons.map((i) => i.data);

if (flag === "--check") {
  const { res } = load();
  const group = Resource.IconGroupEntry.fromEntries(res.entries);
  const first = group[0];
  const ok = first && first.icons.length === icons.length;
  console.log(`[electron-icon] check: ${ok ? "SPARK ICON PRESENT" : "ORIGINAL ICON"} (groups=${group.length}, sizes=${first ? first.icons.length : 0})`);
  process.exit(ok ? 0 : 1);
}

const backup = `${exePath}.orig-before-spark-icon`;
if (!existsSync(backup)) copyFileSync(exePath, backup);

const { exe, res } = load();
const groups = Resource.IconGroupEntry.fromEntries(res.entries);
if (groups.length === 0) {
  console.error("[electron-icon] no icon group found in the exe; nothing changed");
  process.exit(1);
}
for (const g of groups) {
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icons);
}
const versions = Resource.VersionInfo.fromEntries(res.entries);
for (const v of versions) {
  const strings = { FileDescription: "Spark", ProductName: "Spark", InternalName: "Spark", OriginalFilename: "electron.exe", CompanyName: "Spark" };
  for (const lang of v.getAllLanguagesForStringValues()) v.setStringValues(lang, strings);
  v.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
// Write a new file and swap it in, so a hard-linked copy elsewhere (pnpm store, other trees) is never changed.
const tmp = `${exePath}.spark-new`;
writeFileSync(tmp, Buffer.from(exe.generate()));
unlinkSync(exePath);
renameSync(tmp, exePath);
console.log(`[electron-icon] applied to ${exePath} (backup: ${backup})`);
