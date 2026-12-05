// The type package's version is pinned to the extension API version (docs/plugins/extension-host.md §17.9):
// plugin authors judge usable capabilities by package version, so a mismatch installs the wrong version.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
// Neither the example plugin nor the type package is on shared's dependency chain; read the protocol source by relative path for this one constant only.
import { EXTENSION_API_VERSION } from "../../shared/src/extension-host/manifest.js";

describe("@zcode-dev/plugin-api version", () => {
  it("equals EXTENSION_API_VERSION", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version?: unknown };
    expect(manifest.version).toBe(EXTENSION_API_VERSION);
  });
});
