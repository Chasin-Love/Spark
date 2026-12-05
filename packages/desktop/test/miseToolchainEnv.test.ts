import { describe, expect, it } from "vitest";
import { delimiter, dirname } from "node:path";

import { withPinnedNodePath } from "../../../scripts/mise-toolchain-env.mjs";

describe("mise toolchain child environment", () => {
  it("puts the launcher Node directory first without duplicating it", () => {
    const nodeDirectory = dirname(process.execPath);
    const originalPath = ["/opt/homebrew/bin", nodeDirectory, "/usr/bin", nodeDirectory].join(
      delimiter,
    );

    const result = withPinnedNodePath({ PATH: originalPath, KEEP_ME: "yes" }, process.execPath);

    expect(result.PATH?.split(delimiter)).toEqual([nodeDirectory, "/opt/homebrew/bin", "/usr/bin"]);
    expect(result.KEEP_ME).toBe("yes");
  });

  it("preserves Windows Path casing so pnpm.cmd remains discoverable", () => {
    const nodeDirectory = dirname(process.execPath);
    const originalPath = ["C:/tools/pnpm", nodeDirectory, "C:/Windows/System32"].join(delimiter);

    const result = withPinnedNodePath({ Path: originalPath, KEEP_ME: "yes" }, process.execPath);

    // Fix reason: a Windows drive letter contains `:`; splitting by the macOS/Linux host separator breaks the simulated Windows path first.
    expect(result.Path).toBe(
      [nodeDirectory, "C:/tools/pnpm", "C:/Windows/System32"].join(delimiter),
    );
    expect(result.PATH).toBeUndefined();
  });
});
