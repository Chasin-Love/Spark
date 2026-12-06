import { describe, expect, it } from "vitest";

import { buildRepoMap, extractSymbols, type RepoMapFileSystem } from "./repoMap.js";

function fakeFs(tree: Record<string, string>): RepoMapFileSystem {
  const dirs = new Map<string, Array<{ isDirectory: boolean; name: string }>>();
  for (const path of Object.keys(tree)) {
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join("/") || ".";
      const name = parts[i]!;
      const isDirectory = i < parts.length - 1;
      const list = dirs.get(dir) ?? [];
      if (!list.some((entry) => entry.name === name)) list.push({ isDirectory, name });
      dirs.set(dir, list);
    }
  }
  return {
    readDir: async (path) => {
      const list = dirs.get(path === "" ? "." : path);
      if (!list) throw new Error(`no such dir ${path}`);
      return list;
    },
    readFile: async (path) => {
      const content = tree[path];
      if (content === undefined) throw new Error(`no such file ${path}`);
      return content;
    },
    statMtimeMs: async () => 1,
  };
}

describe("v121 repo map", () => {
  it("extracts top-level declarations, not indented bodies", () => {
    const content = [
      "import { x } from './x';",
      "export function foo(a: string): number {",
      "  return 1;",
      "}",
      "export class Bar {",
      "  method() {",
      "    const nope = 1;",
      "  }",
      "}",
      "export interface Baz { a: string }",
      "export const qux = async (): Promise<void> => {",
      "};",
      "const hidden = 1;",
    ].join("\n");
    const symbols = extractSymbols(content);
    expect(symbols.some((s) => s.startsWith("export function foo(a: string): number"))).toBe(true);
    expect(symbols).toContain("export class Bar");
    expect(symbols).toContain("export interface Baz");
    expect(symbols.some((s) => s.startsWith("export const qux"))).toBe(true);
    expect(symbols.some((s) => s.includes("nope"))).toBe(false);
    expect(symbols.some((s) => s.includes("hidden"))).toBe(false);
  });

  it("ranks the most-imported file first and skips node_modules and tests", async () => {
    const result = await buildRepoMap({
      fs: fakeFs({
        "src/core.ts": "export function core(): void {}",
        "src/a.ts": "import { core } from './core';\nexport function a(): void { core(); }",
        "src/b.ts": "import { core } from './core';\nimport { a } from './a';\nexport function b(): void { core(); a(); }",
        "node_modules/pkg/index.ts": "export function pkg(): void {}",
        "src/core.test.ts": "export function testCore(): void {}",
      }),
      root: "",
    });
    expect(result.text).toContain("src/core.ts:");
    expect(result.text.indexOf("src/core.ts:")).toBeLessThan(result.text.indexOf("src/a.ts:"));
    expect(result.text).not.toContain("node_modules");
    expect(result.text).not.toContain("core.test.ts");
    expect(result.filesScanned).toBe(3);
  });

  it("stays inside the character budget and reports truncation", async () => {
    const tree: Record<string, string> = {};
    for (let i = 0; i < 20; i += 1) {
      tree[`src/file${String(i).padStart(2, "0")}.ts`] =
        `export function symbolNumber${i}(argument: string): void {}`;
    }
    const result = await buildRepoMap({ budgetChars: 400, fs: fakeFs(tree), root: "" });
    expect(result.text.length).toBeLessThanOrEqual(400);
    expect(result.truncated).toBe(true);
    expect(result.filesListed).toBeLessThan(20);
  });

  it("never throws on unreadable directories", async () => {
    const fs = fakeFs({ "src/a.ts": "export function a(): void {}" });
    const result = await buildRepoMap({
      fs: { ...fs, readDir: async () => { throw new Error("denied"); } },
      root: "",
    });
    expect(result.text).toBe("");
    expect(result.filesScanned).toBe(0);
  });
});
