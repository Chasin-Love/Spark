import { describe, expect, it, vi } from "vitest";

/**
 * CUA output policy: the reference is fetched on demand; the host does not push it.
 *
 * Bug (real device, 2026-09-11): before the first CUA call, the SDK would write docs/computer-use.md into the output automatically,
 * while the model had just fetched the largely overlapping SKILL via the Skill tool - the same content entered the context twice (13.1KB +
 * 13.8KB, with sections overlapping by more than half). The policy was aligned with Browser Use: the model fetches the docs itself
 * via `nodeRepl.write(await agent.documentation.get("computer-use"))`.
 *
 * Observation results are still shown automatically by the SDK (`Target`): v1 once wrote this as a discipline in SKILL,
 * and a model forgetting it lost the whole observation; the conclusion of that revert is kept in the comments of computer-use-client.mjs.
 */

const WRITTEN: string[] = [];

async function makeGlobals(bridgeOverrides: Record<string, unknown> = {}) {
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const clientUrl = fileURLToPath(new URL("../../spark-cua-plugin/scripts/computer-use-client.mjs", import.meta.url));
  const documentationRoot = join(dirname(clientUrl), "..", "docs");
  const bridge = {
    call: vi.fn(async () => ({ content: [{ type: "text", text: "ok" }] })),
    assertAvailable: () => {},
    documentationRoot,
    ...bridgeOverrides,
  };
  const globals = {
    [Symbol.for("forge.node-repl.computer-use-bridge")]: bridge,
    nodeRepl: { write: (text: string) => { WRITTEN.push(text); } },
  };
  const mod = await import(clientUrl);
  await mod.setupComputerUseRuntime({ globals });
  return { globals, bridge, mod };
}

const referenceOf = (writes: readonly string[]) =>
  writes.find((text) => text.startsWith("# Computer Use"));

describe("computer-use output policy", () => {
  it("never pushes the reference, on the first call or any later one", async () => {
    WRITTEN.length = 0;
    const { globals } = await makeGlobals();
    await globals.agent.computerUse.computer.list_apps({});
    expect(referenceOf(WRITTEN)).toBeUndefined();
    await globals.agent.computerUse.computer.list_apps({});
    expect(referenceOf(WRITTEN)).toBeUndefined();
  });

  it("serves the reference through agent.documentation for the model to write", async () => {
    const { globals } = await makeGlobals();
    const doc = await (
      globals.agent as { documentation: { get: (name: string) => Promise<string> } }
    ).documentation.get("computer-use");
    expect(doc).toMatch(/^# Computer Use/u);
    // The on-demand copy is still the complete reference: the model only pays this budget when it needs the parameter shapes.
    expect(doc).toMatch(/## Tool arguments/u);
  });
});
