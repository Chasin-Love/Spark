// SPARK-CHECK: READ-ONLY report about this PC. It does not delete, move or change anything,
// does not use the network, and never prints keys, tokens, chat text or setting values.
// The only thing it writes is ONE new text report file (never overwrites an old one).
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, openSync, closeSync, readSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const env = process.env;
const HOME = env.SPARK_CHECK_HOME || os.homedir();
const APPDATA = env.SPARK_CHECK_APPDATA || env.APPDATA || join(HOME, "AppData", "Roaming");
const TREES = (env.SPARK_CHECK_TREES || "C:\\spark-n7;C:\\spark-n6;C:\\spark-clean;C:\\ssrc").split(";").filter(Boolean);
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const OUT = env.SPARK_CHECK_OUT || `C:\\spark-check-report-${stamp}.txt`;

// Folders of the OLD installs. The stamp mode records, read-only, the newest file time in each; the report compares.
const OLD_FOLDERS = [join(HOME, ".spark"), join(APPDATA, "Spark Dev"), join(APPDATA, "Spark")];
function newestMtime(root, depth = 0) {
  let best = 0;
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = join(root, e.name);
    try {
      const m = statSync(p).mtimeMs;
      if (m > best) best = m;
      if (e.isDirectory() && depth < 4) best = Math.max(best, newestMtime(p, depth + 1));
    } catch { /* unreadable: skip */ }
  }
  return best;
}
const STAMP_FILE = env.SPARK_CHECK_STAMP || "";
if (env.SPARK_CHECK_MODE === "stamp") {
  const snap = {};
  for (const f of OLD_FOLDERS) snap[f] = existsSync(f) ? newestMtime(f) : -1;
  writeFileSync(STAMP_FILE, JSON.stringify(snap), "utf8");
  console.log("Old-folder stamp saved (read-only): " + STAMP_FILE);
  process.exit(0);
}

const lines = [];
const say = (s = "") => { lines.push(s); console.log(s); };
const head = (s) => { say(""); say("=== " + s + " ==="); };
const safe = (fn, fallback = "unreadable") => { try { return fn(); } catch (e) { return `${fallback} (${e.code || e.message})`; } };
const sh = (cmd) => {
  try { return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 }).trim(); }
  catch (e) { const o = e.stdout ? String(e.stdout).trim() : ""; return o || `unreadable (${e.code || e.message})`; }
};

// Anything that looks like a secret is hidden before it is shown.
function redact(text) {
  return text
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, "[hidden-jwt]")
    .replace(/\b(sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{12,}/g, "[hidden-key]")
    .replace(/\b(bearer|basic)\s+[^\s"',;}]{6,}/gi, "$1 [hidden]")
    .replace(/(authorization|api[_-]?key|token|secret|password|cookie)(["':=\s]+)[^\s"',;}]{6,}/gi, "$1$2[hidden]")
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "[hidden-long-string]");
}
function dirStats(root, limit = 400000) {
  let files = 0, bytes = 0, stopped = false;
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (files >= limit) { stopped = true; stack.length = 0; break; }
      const p = join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { files++; try { bytes += statSync(p).size; } catch {} }
    }
  }
  return { files, bytes, stopped };
}
const mb = (b) => (b / 1048576).toFixed(1) + " MB";

say("SPARK-CHECK report (read-only). Created " + new Date().toString());
say("Read it before you send it. It holds paths, versions, counts and the last log lines with secrets hidden. No chat text, no keys.");
const me = fileURLToPath(import.meta.url);
say("This checker file: " + me + "  sha256=" + createHash("sha256").update(readFileSync(me)).digest("hex"));

head("1. Machine");
say("Windows user folder: " + HOME);
say("Node: " + process.version + " | pnpm: " + sh("pnpm --version") + " | OS: " + os.type() + " " + os.release() + " " + os.arch());
say("Disk free (system drive): " + sh('powershell -NoProfile -Command "[math]::Round((Get-PSDrive C).Free/1GB,1).ToString() + \' GB\'"'));

head("2. Source trees");
for (const t of TREES) {
  say(`-- ${t}: ${existsSync(t) ? "exists" : "NOT FOUND"}`);
  if (!existsSync(t)) continue;
  const pj = safe(() => JSON.parse(readFileSync(join(t, "package.json"), "utf8")));
  say("   package.json name/version: " + (typeof pj === "object" ? `${pj.name} ${pj.version}` : pj));
  const lab = join(t, "packages", "ui", "src", "lib", "sparkBuildLabel.ts");
  say("   build label file: " + (existsSync(lab) ? safe(() => readFileSync(lab, "utf8").match(/"([^"]+)"/)?.[1]) : "none (this tree is older than N6)"));
  const hasSidebar = existsSync(join(t, "packages", "ui", "src", "settings", "SidebarAutoHideSetting.tsx"));
  say("   Settings auto-hide switch code present: " + (hasSidebar ? "YES" : "NO"));
  const markers = join(t + "-state");
  say("   installer state folder " + markers + ": " + (existsSync(markers) ? safe(() => readdirSync(markers).join(", ")) : "none"));
  // electron.exe icon
  const pathTxt = join(t, "node_modules", "electron", "path.txt");
  let exe = null;
  const dirs = [join(t, "node_modules", "electron", "dist"), ...safe(() => readdirSync(join(t, "node_modules", ".pnpm")).filter((n) => n.startsWith("electron@")).map((n) => join(t, "node_modules", ".pnpm", n, "node_modules", "electron", "dist")), [])];
  for (const d of Array.isArray(dirs) ? dirs : []) if (existsSync(join(d, "electron.exe"))) { exe = join(d, "electron.exe"); break; }
  void pathTxt;
  if (!exe) { say("   electron.exe: not found in this tree"); continue; }
  say("   electron.exe: " + exe + " (" + mb(statSync(exe).size) + ")");
  say("   backup of original exe present: " + existsSync(exe + ".orig-before-spark-icon"));
  const script = join(t, "scripts", "apply-dev-electron-icon.mjs");
  if (!existsSync(script)) { say("   icon check: script not in this tree (older than N6)"); continue; }
  const ico = join(t, "packages", "desktop", "build", "icon.ico");
  say("   icon check: " + sh(`node "${script}" "${exe}" "${ico}" --check`).replace(/\r?\n/g, " "));
}

head("3. Where Spark keeps its data (names, sizes, counts only)");
const sparkDir = join(HOME, ".spark");
say(sparkDir + ": " + (existsSync(sparkDir) ? "exists" : "NOT FOUND"));
if (existsSync(sparkDir)) {
  const st = dirStats(sparkDir);
  say(`   total: ${st.files} files, ${mb(st.bytes)}${st.stopped ? " (stopped counting early)" : ""}`);
  for (const e of safe(() => readdirSync(sparkDir, { withFileTypes: true }), [])) {
    if (!e.isDirectory()) { say(`   file   ${e.name}`); continue; }
    const s = dirStats(join(sparkDir, e.name));
    say(`   folder ${e.name}: ${s.files} files, ${mb(s.bytes)}`);
  }
  const db = join(sparkDir, "v2", "tasks-index.sqlite");
  say("Task index database: " + db + " " + (existsSync(db) ? `(${mb(statSync(db).size)})` : "NOT FOUND"));
  if (existsSync(db)) {
    try {
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
      const d = new DatabaseSync(db, { readOnly: true });
      const rows = d.prepare("SELECT task_id, meta_json, deleted, archived FROM tasks").all();
      const need = ["taskId", "traceId", "title", "workspacePath", "createdAt", "updatedAt", "mode"];
      let invalid = 0; const missingCount = {};
      for (const r of rows) {
        let m; try { m = JSON.parse(r.meta_json); } catch { m = null; }
        const miss = m && typeof m === "object" ? need.filter((k) => m[k] === undefined || m[k] === null || m[k] === "") : ["(not JSON)"];
        if (miss.length) { invalid++; for (const k of miss) missingCount[k] = (missingCount[k] || 0) + 1; }
      }
      say(`   tasks in index: ${rows.length} (deleted flag: ${rows.filter((r) => r.deleted).length}, archived: ${rows.filter((r) => r.archived).length})`);
      say(`   rows whose meta_json is missing a required field (field NAMES only): ${invalid}` + (invalid ? "  " + JSON.stringify(missingCount) : ""));
      const shapes = {};
      for (const r of rows) {
        let m; try { m = JSON.parse(r.meta_json); } catch { m = null; }
        if (m && typeof m === "object" && need.some((k) => m[k] === undefined || m[k] === null || m[k] === "")) {
          const k = Object.keys(m).sort().join(",") || "(empty object)";
          shapes[k] = (shapes[k] || 0) + 1;
        }
      }
      say("   key names found in those incomplete rows (names only, no values): " + (Object.keys(shapes).length ? JSON.stringify(shapes) : "none"));
      d.close();
    } catch (e) { say("   could not read the database read-only: " + (e.code || e.message)); }
  }
}

head("4. Electron profile of the dev app (only the sidebar auto-hide key is looked at)");
for (const name of ["Spark Dev", "Spark", "Spark Preview"]) {
  const root = join(APPDATA, name);
  say(`${root}: ${existsSync(root) ? "exists" : "not found"}`);
  const ldb = join(root, "Local Storage", "leveldb");
  if (!existsSync(ldb)) continue;
  const key = Buffer.from("sidebar-auto-hide");
  const files = safe(() => readdirSync(ldb).filter((f) => /\.(log|ldb)$/.test(f)).map((f) => ({ f, t: statSync(join(ldb, f)).mtimeMs })).sort((a, b) => b.t - a.t), []);
  let verdict = "key not found in readable files (default applies: OFF). The stored data can be compressed, so this is not proof.";
  for (const { f } of Array.isArray(files) ? files : []) {
    const buf = safe(() => readFileSync(join(ldb, f)), null);
    if (!Buffer.isBuffer(buf)) continue;
    const i = buf.lastIndexOf(key);
    if (i < 0) continue;
    const v = buf.subarray(i + key.length, i + key.length + 4);
    const bytes = [...v];
    const ch = bytes.find((b) => b === 0x30 || b === 0x31);
    verdict = `found in ${f}: next bytes ${bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ")} => ${ch === 0x31 ? "ON (1)" : ch === 0x30 ? "OFF (0)" : "unclear"}`;
    break;
  }
  say("   sidebar-auto-hide: " + verdict);
}

head("5. Last 80 lines of the newest log (secrets hidden)");
const NATIVE_HOME = env.SPARK_CHECK_NATIVE_HOME || "C:\\spark-native-data\\home";
const SPARK_LOG_DIRS = [
  join(HOME, ".spark", "logs"), join(HOME, ".spark", "cli", "logs"), join(HOME, ".spark", "v2", "logs"),
  join(NATIVE_HOME, ".spark", "logs"), join(NATIVE_HOME, ".spark", "cli", "logs"), join(NATIVE_HOME, ".spark", "v2", "logs"),
];
const logDirs = [...SPARK_LOG_DIRS, ...TREES, join(APPDATA, "Spark Dev", "logs"), join(APPDATA, "Spark Dev")];
let newest = null;
for (const d of logDirs) {
  for (const f of safe(() => readdirSync(d), [])) {
    if (!/\.(log|txt)$/i.test(f) || /spark-check-report|native-check-stdout|native-check-stderr/.test(f)) continue;
    const p = join(d, f);
    const s = safe(() => statSync(p), null);
    if (s && s.isFile() && (!newest || s.mtimeMs > newest.t)) newest = { p, t: s.mtimeMs };
  }
}
if (!newest) say("no log file found");
else {
  say("file: " + newest.p + "  modified " + new Date(newest.t).toString());
  const size = statSync(newest.p).size, len = Math.min(size, 200000), fd = openSync(newest.p, "r"), buf = Buffer.alloc(len);
  readSync(fd, buf, 0, len, size - len); closeSync(fd);
  for (const l of buf.toString("utf8").split(/\r?\n/).filter(Boolean).slice(-80)) say(redact(l).slice(0, 400));
  const key = buf.toString("utf8").split(/\r?\n/).filter((l) => /\[spark-paths\]|\[taskbar-icon\]/.test(l)).slice(-4);
  say(""); say("Lines about paths and taskbar icon in that file (last 4):");
  for (const l of key) say(redact(l).slice(0, 500));
  if (!key.length) say("(none in the last 200 KB)");
}

head("5b. Send-to-answer timing (ttft.spark lines, newest 30) and log folders");
for (const d of SPARK_LOG_DIRS) say("   log folder " + d + ": " + (existsSync(d) ? readdirSync(d).length + " files" : "not there"));
const ttft = [];
for (const d of SPARK_LOG_DIRS) {
  for (const f of safe(() => readdirSync(d), [])) {
    if (!/^spark-.*\.jsonl$/i.test(f)) continue;
    const text = safe(() => readFileSync(join(d, f), "utf8"), "");
    for (const l of text.split(/\r?\n/)) {
      if (!l.includes("ttft.spark.")) continue;
      const o = safe(() => JSON.parse(l), null);
      if (o) ttft.push({ t: o.timestamp || "", ev: String(o.event || "").replace("ttft.spark.", ""), ms: o.elapsedMs, model: o.modelId });
    }
  }
}
ttft.sort((a, b) => String(a.t).localeCompare(String(b.t)));
if (!ttft.length) say("no ttft.spark lines yet (this build has no timing log, or no message was sent since it was installed)");
for (const r of ttft.slice(-30)) say(`   ${r.t}  ${r.ev}  ${r.ms} ms  ${r.model ?? ""}`);

head("6. Telemetry switch and running Spark processes");
say("SPARK_TELEMETRY_ENABLED is " + (env.SPARK_TELEMETRY_ENABLED === "1" ? "SET to 1 (telemetry can be sent if a build has an endpoint)" : "not set to 1 (telemetry is OFF)") + " in this window.");
say("SPARK_ALLOW_VENDOR_ENDPOINTS is " + (env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1" ? "SET to 1 (vendor hosts allowed)" : "not set to 1 (vendor hosts blocked)") + " in this window.");
say("Running programs whose name starts with electron or Spark (path only):");
say(sh('powershell -NoProfile -Command "Get-Process | Where-Object { $_.ProcessName -match \'^(electron|Spark)\' } | Select-Object -ExpandProperty Path -Unique"') || "none");

const tcLog = env.SPARK_CHECK_TYPECHECK_LOG;
if (tcLog) {
  head("7. Type check result (error lines only, first 60)");
  if (!existsSync(tcLog)) say("log not found: " + tcLog);
  else {
    const errs = readFileSync(tcLog, "utf8").split(/\r?\n/).filter((l) => /error TS\d+/.test(l));
    say(errs.length ? errs.length + " error line(s):" : "no 'error TS' lines found");
    for (const l of errs.slice(0, 60)) say(redact(l).slice(0, 300));
  }
}

const nativeData = env.SPARK_CHECK_NATIVE_DATA;
if (nativeData) {
  head("8. Native app isolation (names, sizes, counts only)");
  say("Native data folder " + nativeData + ": " + (existsSync(nativeData) ? "exists" : "NOT FOUND (the native app has not been started yet)"));
  if (existsSync(nativeData)) {
    const walk = (root, depth) => {
      for (const e of safe(() => readdirSync(root, { withFileTypes: true }), [])) {
        if (e.isDirectory()) {
          const st = dirStats(join(root, e.name));
          say("   ".repeat(depth + 1) + `folder ${e.name}: ${st.files} files, ${mb(st.bytes)}`);
          if (depth < 1) walk(join(root, e.name), depth + 1);
        } else say("   ".repeat(depth + 1) + "file   " + e.name);
      }
    };
    walk(nativeData, 0);
  }
  const stampFile = env.SPARK_CHECK_STAMP_COMPARE;
  if (stampFile && existsSync(stampFile)) {
    const before = JSON.parse(readFileSync(stampFile, "utf8"));
    say("Old folders: newest file time now compared with the time recorded before the native app started:");
    for (const f of OLD_FOLDERS) {
      const now = existsSync(f) ? newestMtime(f) : -1;
      const was = before[f];
      say(`   ${f}: ` + (was === undefined ? "no record" : now === was ? "UNCHANGED (the native app did not write here)" : now > was ? "CHANGED after the stamp (something wrote here; this can also be a still-running dev Spark)" : "older than the stamp"));
    }
  }
}

say(""); say("End of report. Nothing was changed on this PC.");
let out = OUT, n = 1;
while (existsSync(out)) out = OUT.replace(/(\.txt)?$/, `-${n++}.txt`);
writeFileSync(out, lines.join("\r\n"), { flag: "wx" });
console.log("\nReport saved to: " + out);
