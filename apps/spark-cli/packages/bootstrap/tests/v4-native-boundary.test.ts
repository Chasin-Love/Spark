// Structural prohibition (08-phasing M4 native redo, the 2026-07-06 ruling):
// forge-protocol-v4/ is the native implementation layer of the new protocol; importing any module of the old protocol directory (forge-protocol/) is forbidden.
// Background: M4 was once implemented as "v4 command bridge translating back to server-operations" (backup backup/opus-m4-m5-20260706);
// the bridge made the old protocol the real executor, e2e green was borrowed green from old code, and waves 2/3 could never delete it - this test pins "no bridge,
// new never calls old" from verbal discipline into a second hard gate beyond compile time: anyone (agent included) taking the shortcut turns this test red first.
// The allowed direction is reverse: a binder in the old protocol directory (like v4-bridge.ts) may import the v4 gateway for transitional wiring,
// and that binder slims line by line as native handlers roll out, deleted with wave 2.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const v4Dir = fileURLToPath(
  new URL("../src/forge-protocol-v4/", import.meta.url),
);

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectTsFiles(fullPath));
      continue;
    }
    if (entry.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

/** Matches the module specifier of import/export ... from "<path>" and dynamic import("<path>"). */
function collectImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const staticPattern = /(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/g;
  const dynamicPattern = /import\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const pattern of [staticPattern, dynamicPattern]) {
    for (const match of source.matchAll(pattern)) {
      specifiers.push(match[1]);
    }
  }
  return specifiers;
}

/**
 * The reference signature of the old protocol directory: the path contains a "forge-protocol/" segment.
 * No exclusion logic needed: "forge-protocol-v4/" has "-v4/" rather than "/" after "protocol", so the literal never matches;
 * the earlier-added (?!.*-v4) would instead wrongly pass old-directory files like "forge-protocol/xx-v4.js" (a lookahead false negative).
 */
function isLegacyProtocolImport(specifier: string): boolean {
  return /(?:^|\/)forge-protocol\//.test(specifier.replace(/\\/g, "/"));
}

describe("v4 原生边界禁令（无桥）", () => {
  it("forge-protocol-v4/ 下任何文件不得 import 旧协议目录（forge-protocol/）", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(v4Dir)) {
      const source = readFileSync(file, "utf8");
      for (const specifier of collectImportSpecifiers(source)) {
        if (isLegacyProtocolImport(specifier)) {
          violations.push(`${relative(v4Dir, file)} → ${specifier}`);
        }
      }
    }
    expect(
      violations,
      `v4 原生层出现对旧协议的 import（违反 08-phasing M4「无桥」禁令）：\n${violations.join("\n")}`,
    ).toEqual([]);
  });
});
