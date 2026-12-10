import { promises as fs } from "node:fs";
import path from "node:path";

import {
  countPublicMethods,
  discoverFiles,
  importDeclarationsOf,
  isException,
  layerForFile,
  loadPolicy,
  manifestRequires,
  moduleForFile,
  posix,
  publicEntrypointMatches,
  resolveImport,
} from "./policy.mjs";
import { loadWorkspace } from "./resolver.mjs";
import { cycleViolations, unmanagedNewFileViolations, violation } from "./violations.mjs";

async function readBaseline(cwd) {
  try {
    return JSON.parse(await fs.readFile(path.join(cwd, ".architecture-baseline.json"), "utf8"));
  } catch {
    return { version: 1, violations: [] };
  }
}

export async function checkArchitecture({
  cwd = process.cwd(),
  changedFiles = null,
  addedFiles = null,
} = {}) {
  const policy = await loadPolicy(cwd);
  const workspace = await loadWorkspace(cwd);
  const files = await discoverFiles(policy);
  const knownFiles = new Set(files);
  const modulesByFile = new Map(files.map((file) => [file, moduleForFile(file, policy)]));
  const edges = new Map(files.map((file) => [file, []]));
  const violations = [];
  const manifestRequiresByModule = new Map();
  const moduleIds = new Set(policy.modules.map((module) => module.id));

  const today = new Date().toISOString().slice(0, 10);
  for (const exception of policy.exceptions) {
    if (exception.expires && exception.expires < today) {
      violations.push(
        violation({
          cwd,
          rule: "expired-exception",
          file: path.join(cwd, "architecture-policy.yaml"),
          detail: exception.id ?? exception.rule,
          message: `Exception ${exception.id ?? exception.rule} expired on ${exception.expires}`,
          global: true,
        }),
      );
    }
  }

  for (const module of policy.modules.filter((item) => item.managed)) {
    const moduleFiles = files.filter((file) => modulesByFile.get(file)?.id === module.id);
    const manifest = moduleFiles.find((file) => path.basename(file) === "module.ts");
    if (manifest) {
      const declared = manifestRequires(await fs.readFile(manifest, "utf8"));
      if (declared) {
        manifestRequiresByModule.set(module.id, declared);
        // manifest-policy-mismatch: the docs say "policy and module declarations must verify each other", but the first version only preferred reading module.ts.
        const unknown = declared.filter((id) => !moduleIds.has(id));
        const onlyInManifest = declared.filter((id) => !module.requires.includes(id));
        const onlyInPolicy = module.requires.filter((id) => !declared.includes(id));
        if (unknown.length || onlyInManifest.length || onlyInPolicy.length) {
          const parts = [];
          if (unknown.length) parts.push(`Unknown modules ${unknown.join(", ")}`);
          if (onlyInManifest.length) parts.push(`Declared only in module.ts: ${onlyInManifest.join(", ")}`);
          if (onlyInPolicy.length) parts.push(`Declared only in policy: ${onlyInPolicy.join(", ")}`);
          violations.push(
            violation({
              cwd,
              rule: "manifest-policy-mismatch",
              file: manifest,
              detail: parts.join("; "),
              module,
              message: `requires disagree between module.ts and architecture-policy.yaml: ${parts.join("; ")}`,
            }),
          );
        }
      }
    }
    // The App unit tests are retired; module boundaries rely on contracts, examples and docs, and test skeletons are no longer enforced.
    const required = ["module.ts", "contract.ts", "contract.example.ts", "CONTRACT.md"];
    for (const artifact of required) {
      // Fix rationale: discoverFiles only collects source extensions, so CONTRACT.md is never in moduleFiles,
      // and the first version false-reported a missing CONTRACT.md for every managed module (it went unnoticed because --changed scoped it away).
      const present = (
        await Promise.all(
          module.roots.map((root) =>
            fs.stat(path.join(root, artifact)).then(
              () => true,
              () => false,
            ),
          ),
        )
      ).some(Boolean);
      if (!present) {
        violations.push(
          violation({
            cwd,
            rule: "missing-module-artifact",
            file: module.roots[0],
            detail: artifact,
            module,
            message: `Module ${module.id} is missing ${artifact}`,
          }),
        );
      }
    }
  }

  for (const file of files) {
    // CONTRACT.md only takes part in artifact-existence checks; examples in the doc must not count as source dependencies or source line counts.
    if (path.extname(file) === ".md") continue;
    const module = modulesByFile.get(file);
    if (!module) continue;
    const source = await fs.readFile(file, "utf8");
    const declarations = importDeclarationsOf(file, source);
    // Edges are built for all files (including unmanaged), or --changed's reverse closure and cycle detection would both miss edges; rules apply only to managed modules.
    for (const { specifier } of declarations) {
      const target = resolveImport(file, specifier, knownFiles, workspace);
      if (target) edges.get(file).push(target);
    }
    if (policy.global.managedOnly && !module.managed) continue;

    const lines = source.split(/\r?\n/).length;
    if (lines > policy.global.maxFileLines && !isException(policy, "max-file-lines", file, cwd)) {
      violations.push(
        violation({
          cwd,
          rule: "max-file-lines",
          file,
          detail: String(lines),
          module,
          message: `File has ${lines} lines, over the limit of ${policy.global.maxFileLines} lines`,
        }),
      );
    }
    if (path.basename(file).startsWith("contract.") && lines > policy.global.maxContractLines) {
      violations.push(
        violation({
          cwd,
          rule: "max-contract-lines",
          file,
          detail: String(lines),
          module,
          message: `Contract has ${lines} lines, over the limit of ${policy.global.maxContractLines} lines`,
        }),
      );
    }
    const disableCount = source
      .split(/\r?\n/)
      .filter((line) => /(?:oxlint|eslint)-disable/.test(line)).length;
    if (disableCount > 0 && !isException(policy, "disable-count", file, cwd)) {
      violations.push(
        violation({
          cwd,
          rule: "disable-count",
          file,
          detail: String(disableCount),
          module,
          message: `File contains ${disableCount} lint disables`,
        }),
      );
    }
    if (
      path.basename(file) === "contract.ts" &&
      countPublicMethods(source) > policy.global.maxPublicMethods
    ) {
      violations.push(
        violation({
          cwd,
          rule: "max-public-methods",
          file,
          detail: String(countPublicMethods(source)),
          module,
          message: `Contract public methods exceed the limit ${policy.global.maxPublicMethods}`,
        }),
      );
    }
    const importerLayer = layerForFile(file, module);
    const layerOrder = module.layerOrder ?? [];
    for (const { specifier, typeOnly } of declarations) {
      if (
        importerLayer === "domain" &&
        !typeOnly &&
        /^(node:|fs$|path$|http$|https$|net$|child_process$|timers$|electron$|electron\/)/.test(
          specifier,
        )
      ) {
        violations.push(
          violation({
            cwd,
            rule: "domain-io",
            file,
            detail: specifier,
            module,
            message: "The domain layer must not depend on IO, processes, network, timers or electron",
          }),
        );
      }
      const target = resolveImport(file, specifier, knownFiles, workspace);
      if (!target) continue;
      const targetModule = modulesByFile.get(target);
      if (targetModule?.id === module.id) {
        const targetLayer = layerForFile(target, module);
        if (
          importerLayer &&
          targetLayer &&
          layerOrder.includes(importerLayer) &&
          layerOrder.includes(targetLayer) &&
          layerOrder.indexOf(importerLayer) < layerOrder.indexOf(targetLayer)
        ) {
          violations.push(
            violation({
              cwd,
              rule: "layer-direction",
              file,
              detail: target,
              module,
              message: `Layer ${importerLayer} must not depend on the higher layer ${targetLayer}`,
            }),
          );
        }
      }
      // Fix rationale: the first version triggered on module.id === "ui", but ui is an unmanaged module so the rule never ran; it now triggers by layer.
      if (
        (importerLayer === "ui" || module.id === "ui") &&
        /(?:^|\/)(repo|repos|repository|runtime|services?)(?:\/|$)/i.test(
          posix(path.relative(cwd, target)),
        )
      ) {
        violations.push(
          violation({
            cwd,
            rule: "ui-implementation-import",
            file,
            detail: target,
            module,
            message:
              "The UI layer must not directly depend on Repo, Runtime or Service implementations; access through this module's contract/port",
          }),
        );
      }
      if (!targetModule || targetModule.id === module.id) continue;
      const declaredRequires = manifestRequiresByModule.get(module.id) ?? module.requires;
      if (!declaredRequires.includes(targetModule.id)) {
        violations.push(
          violation({
            cwd,
            rule: "module-dependency",
            file,
            detail: target,
            module,
            message: `Module ${module.id} does not declare dependency ${targetModule.id} (import "${specifier}")`,
          }),
        );
      }
      if (policy.global.forbidDeepImports && targetModule.publicEntrypoints.length > 0) {
        if (!publicEntrypointMatches(target, targetModule, cwd)) {
          violations.push(
            violation({
              cwd,
              rule: "deep-import",
              file,
              detail: target,
              module,
              message: `Cross-module access to ${posix(path.relative(cwd, target))} is only allowed through public entrypoints (import "${specifier}")`,
            }),
          );
        }
      }
    }
    if (importerLayer === "domain" && /\b(fetch|setTimeout|setInterval)\s*\(/.test(source)) {
      violations.push(
        violation({
          cwd,
          rule: "domain-io",
          file,
          detail: "runtime-call",
          module,
          message: "The domain layer must not depend on IO, processes, network or timers",
        }),
      );
    }
  }

  if (policy.global.forbidCycles)
    violations.push(...cycleViolations(edges, policy, modulesByFile, cwd));
  if (addedFiles) violations.push(...unmanagedNewFileViolations(addedFiles, policy, cwd));

  const baseline = await readBaseline(cwd);
  const baselineFingerprints = new Set(baseline.violations.map((item) => item.fingerprint));
  const changed = changedFiles
    ? new Set(changedFiles.map((file) => path.resolve(cwd, file)))
    : null;
  if (changed) {
    const reverse = new Map(files.map((file) => [file, []]));
    for (const [from, targets] of edges)
      for (const target of targets) reverse.get(target)?.push(from);
    const queue = [...changed];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const dependent of reverse.get(current) ?? []) {
        if (!changed.has(dependent)) {
          changed.add(dependent);
          queue.push(dependent);
        }
      }
    }
  }
  const scoped = changed
    ? violations.filter((item) => item.global || changed.has(path.resolve(cwd, item.file)))
    : violations;
  const baselineViolations = scoped.filter((item) => baselineFingerprints.has(item.fingerprint));
  const newViolations = scoped.filter((item) => !baselineFingerprints.has(item.fingerprint));
  return {
    policy,
    violations: scoped,
    baselineViolations,
    newViolations,
    baseline,
    changedClosure: changed,
  };
}

/**
 * scope is --changed's change closure. Fix rationale: the first version overwrote the whole baseline with the scoped result,
 * so `baseline:update -- --changed` dropped every entry outside the closure.
 */
export async function updateBaseline({ cwd = process.cwd(), violations, scope = null }) {
  const filename = path.join(cwd, ".architecture-baseline.json");
  const previous = scope ? (await readBaseline(cwd)).violations : [];
  const kept = scope
    ? previous.filter((item) => !item.global && !scope.has(path.resolve(cwd, item.file)))
    : [];
  const merged = new Map();
  for (const item of [...kept, ...violations]) merged.set(item.fingerprint, item);
  const entries = [...merged.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  await fs.writeFile(filename, `${JSON.stringify({ version: 1, violations: entries }, null, 2)}\n`);
  return entries;
}

export { loadPolicy };
export { addedFilesFromGit, changedFilesFromGit, resolveDiffBase } from "./git-base.mjs";
export { generateContext } from "./context.mjs";
export { formatMarkdownReport, formatReport } from "./report.mjs";
