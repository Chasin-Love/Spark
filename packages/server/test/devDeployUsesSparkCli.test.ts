import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("deploy and staging scripts point at the retained spark-cli", () => {
  it("never reference the deleted apps/zcode-cli folder in code paths", () => {
    for (const p of [
      "../../spark-server-cli/src/packaging/stageCli.ts",
    ]) {
      const code = read(p)
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      expect(code, p).not.toContain("apps/zcode-cli");
      expect(code, p).toContain("apps/spark-cli/packages");
    }
  });
});
