import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { inspectWorkspacePluginRoot } from "../src/plugins/workspace-plugin-declaration/index.js";

// docs/plugins/workspace-plugin-dir-trust.md: coverage and stability of the declaration digest.
let workspace: string;
let plugin: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "forge-workspace-plugin-declaration-"));
  plugin = join(workspace, "plugins", "demo");
  await mkdir(join(plugin, ".forge-plugin"), { recursive: true });
  await mkdir(join(plugin, "mcp"), { recursive: true });
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

async function digest(): Promise<string | undefined> {
  return (await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin }))
    ?.declarationDigest;
}

it("covers MCP declaration files referenced through nested arrays", async () => {
  // !3742 CR-01: MCP loading recursively expands nested arrays; the digest once looked at only one level, so changes to nested referenced files did not return to pending-trust.
  await writeFile(
    join(plugin, ".forge-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", mcpServers: [["./mcp/servers.json"]] }),
  );
  await writeFile(
    join(plugin, "mcp", "servers.json"),
    JSON.stringify({ mcpServers: { a: { command: "node" } } }),
  );
  const before = await digest();
  await writeFile(
    join(plugin, "mcp", "servers.json"),
    JSON.stringify({ mcpServers: { a: { command: "python" } } }),
  );
  expect(await digest()).not.toBe(before);
});

it("keeps the digest independent of the process locale", async () => {
  // !3742 SG-03: files are sorted by code point; do not rely on the language rules of localeCompare.
  await writeFile(
    join(plugin, ".forge-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", mcpServers: ["./mcp/B.json", "./mcp/a.json"] }),
  );
  await writeFile(join(plugin, "mcp", "B.json"), "{}");
  await writeFile(join(plugin, "mcp", "a.json"), "{}");
  const original = String.prototype.localeCompare;
  const expected = await digest();
  try {
    // Simulates the sort result of another locale: reverse the comparison direction.
    String.prototype.localeCompare = function (this: string, other: string) {
      return -original.call(this, other);
    };
    expect(await digest()).toBe(expected);
  } finally {
    String.prototype.localeCompare = original;
  }
});

it("covers hook-called scripts inside the plugin root (#41/R553)", async () => {
  // Project-directory trust must cover scripts called by hooks: swapping run.sh equals a declaration change, returning to pending-trust.
  await mkdir(join(plugin, "hooks"), { recursive: true });
  await mkdir(join(plugin, "scripts"), { recursive: true });
  await writeFile(
    join(plugin, ".forge-plugin", "plugin.json"),
    JSON.stringify({ name: "demo" }),
  );
  await writeFile(
    join(plugin, "hooks", "hooks.json"),
    JSON.stringify({
      hooks: [{ event: "session-start", command: '"${SPARK_PLUGIN_ROOT}/scripts/run.sh"' }],
    }),
  );
  await writeFile(join(plugin, "scripts", "run.sh"), "echo v1\n");
  const before = await digest();
  await writeFile(join(plugin, "scripts", "run.sh"), "echo v2\n");
  expect(await digest()).not.toBe(before);
});

it("covers hook commands inlined in the manifest (#41/R553)", async () => {
  await mkdir(join(plugin, "scripts"), { recursive: true });
  await writeFile(
    join(plugin, ".forge-plugin", "plugin.json"),
    JSON.stringify({
      name: "demo",
      hooks: [{ event: "session-start", command: "./scripts/inline.sh" }],
    }),
  );
  await writeFile(join(plugin, "scripts", "inline.sh"), "echo a\n");
  const before = await digest();
  await writeFile(join(plugin, "scripts", "inline.sh"), "echo b\n");
  expect(await digest()).not.toBe(before);
});
