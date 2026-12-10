import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Source-text checks (weak): they prove the guard is in the code, not how the hook behaves at run time.
const src = readFileSync(new URL("../src/hooks/useSettingsSync.ts", import.meta.url), "utf8");

describe("no automatic first-run import scan", () => {
  it("the switch exists and is off", () => {
    expect(src).toContain("const SPARK_FIRST_RUN_IMPORT_SCAN = false;");
  });
  it("the guard sits before the first-run prompt-state read", () => {
    const guard = src.indexOf("if (!SPARK_FIRST_RUN_IMPORT_SCAN)");
    const read = src.indexOf("getFirstRunPromptState()");
    expect(guard).toBeGreaterThan(0);
    expect(read).toBeGreaterThan(guard);
  });
});
