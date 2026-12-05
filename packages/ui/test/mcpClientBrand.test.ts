import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const base = "apps/spark-cli/packages/adapters/src/";

describe("outbound names sent to third parties say Spark, not ZCode (source check)", () => {
  it("MCP client handshake name, OAuth client names and plugin installer agent", () => {
    expect(read(base + "mcp/index.ts")).toContain('options.clientName ?? "spark"');
    expect(read(base + "mcp/oauth.ts")).toContain("`Spark ${this.serverName}`");
    expect(read(base + "mcp/oauth-interactive.ts")).toContain("`Spark ${this.serverName}`");
    expect(read(base + "plugins/github-archive-source.ts")).toContain("Spark-Plugin-Installer");
    for (const f of ["mcp/index.ts", "mcp/oauth.ts", "mcp/oauth-interactive.ts", "plugins/github-archive-source.ts"]) {
      expect(read(base + f)).not.toMatch(/"zcode"\)|`ZCode \$\{|ZCode-Plugin-Installer/);
    }
  });
});
