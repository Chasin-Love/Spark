import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OFFICIAL_DESIGN_REQUIRED_SEED_PATHS } from "../../../apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.js";
import { REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS } from "../src/remote/sparkAgentOfficialPluginAssets.js";

// design's rule files and scripts are read/executed on demand inside the session, so a remote missing one fails only when used; the required paths
// for pre-deploy must therefore cover every locally seeded required path. The server runtime does not depend on bootstrap; the two lists are cross-checked mechanically here.
describe("remote official plugin required paths", () => {
  it("design 覆盖本地 seed 的全部必需路径（references 与磁盘一致、7 个运行时脚本、hook）", () => {
    const remote = new Set<string>(REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS);
    const missing = OFFICIAL_DESIGN_REQUIRED_SEED_PATHS.map((path) => `design-plugin/${path}`).filter(
      (path) => !remote.has(path),
    );
    expect(missing).toEqual([]);
    const seeds: readonly string[] = OFFICIAL_DESIGN_REQUIRED_SEED_PATHS;
    // rule files are read on demand, and one unregistered file errors only when used: the seed list must equal the shipped references directory.
    const referencesDir = fileURLToPath(
      new URL("../../../apps/spark-cli/packages/design-plugin/skills/design/references/", import.meta.url),
    );
    expect(seeds.filter((path) => path.startsWith("skills/design/references/")).sort()).toEqual(
      readdirSync(referencesDir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => `skills/design/references/${name}`)
        .sort(),
    );
    // build-catalog.mjs / frontmatter.mjs generate the catalog at development time only and are not shipped; the remaining scripts are executed in-session.
    expect(seeds.filter((path) => path.startsWith("skills/design/scripts/"))).toHaveLength(7);
  });
});
