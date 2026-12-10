import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rd = (p: string) => readFileSync(resolve(__dirname, "../../", p), "utf8");
describe("harmless host notice stays out of the warning log", () => {
  for (const f of ["desktop/src/main/broadcastHub.ts", "desktop/src/main/taskRealtimeBus.ts"]) {
    it(f, () => {
      const s = rd(f);
      const i = s.indexOf("extension-host/window-ready");
      const w = s.indexOf("invalid host response message");
      expect(i).toBeGreaterThan(0);
      expect(i).toBeLessThan(w);
    });
  }
});
