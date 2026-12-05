#!/usr/bin/env node
/* eslint-disable max-lines -- one script for third-party license inventory / notices / gating; the data tables and the validation logic are maintained together. */
// Third-party license inventory / notices / gating in one script
//
// Usage:
//   node scripts/licenses.mjs notices   generate THIRD-PARTY-NOTICES.md (exact versions, original copyright and license texts)
//   node scripts/licenses.mjs check     manual gate: exit code 1 on any package outside the allowlist or with an unknown license
//
// Data definitions:
// - Installed set = the recursive set of all workspace node_modules, including nested versions and symlinks.
// - Notice generation: third-party-npm.mjs collects the real license files at the exact versions of production dependencies.
// - The prod verdict follows the exact versions in the lockfile's production graph.
// - Commercial/semi-open checks run against the full installed set (prod+dev)
import { generateThirdPartyNotices } from "./generate-third-party-notices.mjs";
import { readVerifiedNotices } from "./third-party-notices.mjs";
import {
  isAllowedLicenseIdentifier,
  isReviewedLegacyLicense,
  legacyLicenseIdentifier,
} from "./license-identifiers.mjs";
import { readFile } from "node:fs/promises";
import {
  readWorkspaceProductionGraph,
  scanInstalledPackages,
  missingProductionPackages,
} from "./third-party-npm.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const command = process.argv[2] || "notices";
if (command === "notices") {
  await generateThirdPartyNotices(ROOT);
  process.exit(0);
}

// The identifier gate and notice generation share the workspace graph and the recursive scan; the production scope is not guessed from package names.
const { required, projects } = await readWorkspaceProductionGraph(ROOT);
const ownNames = new Set(projects.map((project) => project.name));
const installed = new Map();
const MANUAL_LICENSE = {
  "exif-parser": "MIT", // LICENSE.md inside the package
  khroma: "MIT", // license file inside the package
  semaphore: "MIT", // License section of the package README
  "css-value": "MIT", // License section of the package Readme
  "@fig/autocomplete-helpers": "MIT", // LICENSE inside the package
  // react-scan development dependency chain; the license field is missing and the bundled LICENSE is Aiden Bai's standard MIT.
  "@react-grab/cli": "MIT",
};
function normLicense(value) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(normLicense).join(" OR ");
  return value?.type?.trim() || "(missing)";
}
const scanned = await scanInstalledPackages(ROOT, projects);
missingProductionPackages(required, scanned);
for (const [key, { pkg }] of scanned) {
  if (ownNames.has(pkg.name)) continue;
  installed.set(key, {
    name: pkg.name,
    version: pkg.version,
    license: normLicense(
      pkg.license ?? pkg.licenses ?? legacyLicenseIdentifier(pkg) ?? MANUAL_LICENSE[pkg.name],
    ),
    isProd: required.has(key),
  });
}
// ---------- Classification ----------
function classify(raw) {
  const s = raw.replace(/[()]/g, " ").trim();
  if (s === "(missing)" || s === "missing" || s === "") return "missing";
  if (/^UNLICENSED|SEE LICEN[CS]E IN|UNKNOWN|N\/A$/i.test(s)) return "unresolved";
  const or = s
    .split(/\s+OR\s+/i)
    .map((x) => x.trim())
    .filter(Boolean);
  if (or.length > 1 && or.some((x) => isAllowedLicenseIdentifier(x))) return "green";
  const and = s
    .split(/\s+AND\s+/i)
    .map((x) => x.trim())
    .filter(Boolean);
  if (and.length > 1 && and.every((x) => isAllowedLicenseIdentifier(x))) return "green";
  const t = or[0] || and[0] || s;
  if (/\bAGPL/i.test(t)) return "red-agpl";
  if (/\bLGPL/i.test(t)) return "yellow-lgpl";
  if (/\bGPL/i.test(t)) return "red-gpl";
  if (/^(MPL|EPL|CDDL)/i.test(t)) return "yellow-weak";
  if (/^(BUSL|BSL|Elastic|SSPL|PolyForm|FSL|CAL-1)/i.test(t)) return "red-semiopen";
  if (/^CC-BY-NC/i.test(t)) return "red-nc";
  if (/^CC-BY-(ND|SA)/i.test(t)) return "yellow-cc";
  return isAllowedLicenseIdentifier(t) ? "green" : "review";
}
for (const r of installed.values()) r.bucket = classify(r.license);

// ---------- Build-tool license identifier review (not a binary distribution obligations waiver) ----------
const WEAK_ALLOW = [
  [/^lightningcss/, "Build-only dependency at present; if it enters the production graph, re-check the MPL source-availability obligation"],
  // react-scan development dependency chain. The license field says SEE LICENSE IN LICENSE, and the bundled file is actually Modified MIT:
  // MIT plus two use restrictions: "no use as ML training data" and "no resale as a paid hosted service".
  // Currently only run locally/CI as a development diagnostic tool; not distributed with the product and outside the restricted uses; must be re-reviewed if it enters the production graph.
  [
    /react-doctor$/,
    "Dev-only react-scan diagnostic tool; the Modified MIT use restriction does not affect internal use; not distributed with the product",
  ],
];
// ---------- Per-package review verdicts for production dependencies: registered by package name and bound to a license category; blocks again when the license changes ----------
const PROD_REVIEWED = [
  [
    /^@img\/sharp-(libvips-|win32-)/,
    "yellow-lgpl",
    "libvips ships with sharp as a separate, replaceable shared library, used only by real Computer Use screenshots; the notice includes the LGPL-3.0 text",
  ],
  [
    /^elkjs$/,
    "yellow-weak",
    "Used only by the internal dev-docs site apps/dev-docs; not distributed or deployed with the product; used under EPL-2.0",
  ],
];
function weakAllowReason(r) {
  if (r.isProd) {
    for (const [re, bucket, why] of PROD_REVIEWED)
      if (re.test(r.name) && r.bucket === bucket) return why;
    return null;
  }
  for (const [re, why] of WEAK_ALLOW) if (re.test(r.name)) return why;
  return null;
}

if (command === "check") {
  const bad = [];
  for (const r of installed.values()) {
    if (r.bucket === "green" || isReviewedLegacyLicense(r)) continue;
    // Build dependencies with a registered WEAK_ALLOW verdict may sit in the missing/unresolved bucket: their license field
    // is often absent or written as SEE LICENSE IN <file> and cannot be auto-classified into yellow; the human review record itself is the pass verdict.
    if (!r.isProd && weakAllowReason(r)) continue;
    if (r.bucket.startsWith("yellow") && weakAllowReason(r)) continue;
    bad.push(r);
  }
  if (bad.length) {
    console.error(`✗ license check failed: ${bad.length} packages outside the allowlist:`);
    for (const r of bad.sort((a, b) => a.name.localeCompare(b.name)))
      console.error(`  [${r.bucket}] ${r.name}@${r.version} → ${r.license}`);
    console.error(
      "\nAction: replace the dependency, or record a human review conclusion in WEAK_ALLOW (build dependencies) / PROD_REVIEWED (production dependencies) in scripts/licenses.mjs.",
    );
    process.exit(1);
  }
  await readVerifiedNotices(ROOT, { requireComplete: process.argv.includes("--strict") });
  const reviewRequired =
    JSON.parse(await readFile(path.join(ROOT, "third-party/inventory.json"), "utf8"))
      .reviewRequired ?? [];
  if (reviewRequired.length)
    console.warn(
      `${reviewRequired.length} items still need material completed/verified; run node scripts/licenses.mjs check --strict before release; passing the basic check must not be treated as compliance complete.`,
    );
  const n = installed.size;
  console.log(
    `✓ License identifiers and notice freshness check passed: ${n} installed packages (build-dependency reviews ${[...installed.values()].filter((r) => r.bucket.startsWith("yellow")).length} items); material restrictions in third-party/README.md`,
  );
} else {
  console.error("Usage: node scripts/licenses.mjs [notices|check]");
  process.exit(2);
}
