import { describe, expect, it } from "vitest";
import { resolveDefaultEmbeddedSearchBackend } from "../src/app/embedded-search-backend.js";

describe("resolveDefaultEmbeddedSearchBackend", () => {
  it("uses bundled bfs, ugrep, and ripgrep paths by default", () => {
    expect(
      resolveDefaultEmbeddedSearchBackend({
        env: {
          SPARK_BFS_BINARY: "/opt/forge/tools/bfs/bfs",
          SPARK_RG_BINARY: "/opt/forge/tools/ripgrep/rg",
          SPARK_UGREP_BINARY: "/opt/forge/tools/ugrep/ugrep",
        },
      }),
    ).toEqual({
      kind: "native-binaries",
      findCommand: "/opt/forge/tools/bfs/bfs",
      grepCommand: "/opt/forge/tools/ugrep/ugrep",
      rgCommand: "/opt/forge/tools/ripgrep/rg",
    });
  });

  it("falls back to bfs, ugrep, and rg command names when bundled paths are unavailable", () => {
    expect(resolveDefaultEmbeddedSearchBackend({ env: {} })).toEqual({
      kind: "native-binaries",
      findCommand: "bfs",
      grepCommand: "ugrep",
      rgCommand: "rg",
    });
  });

  it("preserves the explicit internal CLI compatibility override", () => {
    expect(
      resolveDefaultEmbeddedSearchBackend({
        env: { SPARK_EMBEDDED_SEARCH_COMMAND: "/tmp/forge-test" },
      }),
    ).toEqual({
      kind: "internal-cli",
      command: "/tmp/forge-test",
      args: ["__internal-search"],
    });
  });
});
