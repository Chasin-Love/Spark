/**
 * architecture:adopt - register a directory as a managed module.
 *
 * Design intent: the unmanaged-new-file rule requires new code to land inside a managed module, so "registering a module"
 * must be cheaper than "bypassing the rule". This command does it in one pass:
 *   1. infer requires from actual imports (mergeable with --requires)
 *   2. generate the missing four-piece skeleton (module.ts / contract.ts / contract.example.ts / CONTRACT.md)
 *   3. register in architecture-policy.yaml (comments preserved; if already present, set managed: true without adding a duplicate)
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseDocument } from "yaml";

import {
  discoverFiles,
  importsOf,
  loadPolicy,
  moduleForFile,
  posix,
  resolveImport,
} from "./policy.mjs";
import { loadWorkspace } from "./resolver.mjs";

const ARTIFACTS = ["module.ts", "contract.ts", "contract.example.ts", "CONTRACT.md"];

function camel(id) {
  return id.replace(/[-_](\w)/g, (_, c) => c.toUpperCase());
}

function templates({ id, requires, layer }) {
  const name = camel(id);
  return {
    "module.ts": `/**
 * ${id} module manifest (architecture-governance managed module).
 * Layer: ${layer}. When changing requires, update architecture-policy.yaml in sync (the checker verifies the two agree).
 */
export const ${name}Module = {
  id: "${id}",
  requires: [${requires.map((item) => `"${item}"`).join(", ")}],
  provides: ["${id}"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
`,
    "contract.ts": `/**
 * ${id} external contract: everything a caller must know to call correctly goes here; the rest is not externally visible.
 * Every method comment spells out: pre/postconditions, idempotency, which events are emitted, whether persistence is awaited.
 */
export type ${name[0].toUpperCase() + name.slice(1)}Id = string & { readonly __brand: "${name[0].toUpperCase() + name.slice(1)}Id" };

export interface ${name[0].toUpperCase() + name.slice(1)}Contract {
  // TODO(${id}): one intent per method, no more than 8.
}
`,
    "contract.example.ts": `/**
 * ${id} standard call example: agents write code by imitation, and this is the copy to imitate.
 */
import type { ${name[0].toUpperCase() + name.slice(1)}Contract } from "./contract.js";

export function example${name[0].toUpperCase() + name.slice(1)}(_contract: ${name[0].toUpperCase() + name.slice(1)}Contract): void {
  // TODO(${id}): show the most common complete call.
}
`,
    "CONTRACT.md": `# ${id}

One page at most. Write only the three things types and tests cannot express: the module's reason to exist, its invariants, and at which hook point its intersection with other modules is handled.

Invariants:

- TODO
`,
  };
}

export async function adoptModule({
  cwd = process.cwd(),
  id,
  roots,
  layer = "adapters",
  owner = null,
  requires = [],
  publicEntrypoints = null,
}) {
  if (!id || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`Invalid module id: ${id}`);
  if (!Array.isArray(roots) || roots.length === 0) throw new Error("At least one --root is required");
  const absoluteRoots = roots.map((root) => path.resolve(cwd, root));
  for (const root of absoluteRoots) {
    const stat = await fs.stat(root).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`root is not a directory: ${root}`);
  }

  const policyPath = path.join(cwd, "architecture-policy.yaml");
  const doc = parseDocument(await fs.readFile(policyPath, "utf8"));
  const modules = doc.get("modules");
  if (!modules || typeof modules.items === "undefined")
    throw new Error("architecture-policy.yaml is missing the modules sequence");
  const existing = modules.items.find((item) => item.get?.("id") === id);
  const primaryRoot = posix(path.relative(cwd, absoluteRoots[0]));
  const entrypoints = publicEntrypoints ?? [
    `${primaryRoot}/index.ts`,
    `${primaryRoot}/contract.ts`,
  ];

  // Infer requires with an "assume already registered" policy view first, so the new module's files are not counted as the legacy module they sit in.
  const currentPolicy = await loadPolicy(cwd);
  const virtualModule = {
    id,
    roots: absoluteRoots,
    managed: true,
    requires: [],
    publicEntrypoints: entrypoints,
    layers: { [layer]: "." },
    layerOrder: [layer],
    owner,
  };
  const virtualPolicy = {
    ...currentPolicy,
    modules: [...currentPolicy.modules.filter((module) => module.id !== id), virtualModule],
  };
  const workspace = await loadWorkspace(cwd);
  const files = await discoverFiles(virtualPolicy);
  const knownFiles = new Set(files);
  const inferred = new Set(requires);
  for (const file of files) {
    if (moduleForFile(file, virtualPolicy)?.id !== id) continue;
    const source = await fs.readFile(file, "utf8");
    for (const specifier of importsOf(file, source)) {
      const target = resolveImport(file, specifier, knownFiles, workspace);
      const targetModule = target && moduleForFile(target, virtualPolicy);
      if (targetModule && targetModule.id !== id) inferred.add(targetModule.id);
    }
  }
  const finalRequires = [...inferred].sort();

  const created = [];
  const rendered = templates({ id, requires: finalRequires, layer });
  for (const artifact of ARTIFACTS) {
    const target = path.join(absoluteRoots[0], artifact);
    const exists = await fs.stat(target).catch(() => null);
    if (exists) continue;
    await fs.writeFile(target, rendered[artifact]);
    created.push(posix(path.relative(cwd, target)));
  }

  let registered = false;
  if (existing) {
    existing.set("managed", true);
    if (!existing.has("requires")) existing.set("requires", finalRequires);
    if (!existing.has("publicEntrypoints")) existing.set("publicEntrypoints", entrypoints);
    if (!existing.has("layers")) existing.set("layers", { [layer]: "." });
    if (owner && !existing.has("owner")) existing.set("owner", owner);
  } else {
    const node = doc.createNode({
      id,
      roots: absoluteRoots.map((root) => posix(path.relative(cwd, root))),
      managed: true,
      requires: finalRequires,
      publicEntrypoints: entrypoints,
      layers: { [layer]: "." },
      ...(owner ? { owner } : {}),
    });
    node.commentBefore = ` ${id}: registered by architecture:adopt`;
    modules.add(node);
    registered = true;
  }
  await fs.writeFile(policyPath, doc.toString({ lineWidth: 0 }));
  await loadPolicy(cwd);
  return {
    id,
    roots: absoluteRoots.map((root) => posix(path.relative(cwd, root))),
    requires: finalRequires,
    created,
    registered,
  };
}
