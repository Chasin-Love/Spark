import { createHash } from "node:crypto";
import path from "node:path";

import { isException, isSourceFile, moduleForFile, posix } from "./policy.mjs";

function fingerprint(rule, file, detail = "") {
  return createHash("sha256").update(`${rule}\0${file}\0${detail}`).digest("hex").slice(0, 16);
}

/**
 * Violation file paths are normalized to posix paths relative to cwd. Fix rationale: the first version wrote absolute paths, so the fingerprint contained machine
 * paths and the baseline never matched between CI and different dev machines (the first baseline was empty, so it went unnoticed).
 */
export function violation({
  rule,
  file,
  detail,
  message,
  module,
  global = false,
  cwd = process.cwd(),
}) {
  const relative = path.isAbsolute(file) ? posix(path.relative(cwd, file)) : posix(file);
  const relativeDetail =
    typeof detail === "string" && path.isAbsolute(detail) && detail.startsWith(cwd)
      ? posix(path.relative(cwd, detail))
      : detail;
  return {
    rule,
    file: relative,
    module: module?.id ?? null,
    detail: relativeDetail,
    message,
    fingerprint: fingerprint(rule, relative, relativeDetail),
    global,
  };
}

export function cycleViolations(edges, policy, modulesByFile, cwd) {
  const state = new Map();
  const stack = [];
  const cycles = [];
  function visit(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      if (!modulesByFile.get(next)?.managed && policy.global.managedOnly) continue;
      if (state.get(next) === 1) {
        const index = stack.indexOf(next);
        cycles.push(stack.slice(index).concat(next));
      } else if (!state.get(next)) visit(next);
    }
    stack.pop();
    state.set(node, 2);
  }
  for (const node of edges.keys()) if (!state.get(node)) visit(node);
  const unique = new Map();
  for (const cycle of cycles) {
    const detail = [...new Set(cycle)]
      .map((item) => posix(path.relative(cwd, item)))
      .sort()
      .join(" -> ");
    const file = cycle[0];
    unique.set(
      detail,
      violation({
        rule: "cycle",
        file,
        detail,
        module: modulesByFile.get(file),
        message: `Circular dependency detected: ${cycle.map((item) => posix(path.relative(cwd, item))).join(" -> ")}`,
        global: true,
        cwd,
      }),
    );
  }
  return [...unique.values()];
}

const TEST_LIKE =
  /(\.(test|spec|stories)\.[cm]?[jt]sx?|\.d\.ts)$|(^|\/)(test|tests|__tests__|e2e|__mocks__|fixtures|scripts)\//;

/**
 * unmanaged-new-file: new source files must belong to a managed module.
 * Fix rationale: under the first version's `managedOnly: true`, a new file written into a legacy root directory (like packages/ui/src/) skipped
 * every rule, so "new code follows these constraints" had no mechanical guarantee; a measured test created a file deep-importing a
 * services implementation in the ui root with 0 violations. Tests, type declarations and test directories are exempt, so tests are not forced into managed modules too.
 */
export function unmanagedNewFileViolations(addedFiles, policy, cwd) {
  if (!policy.global.newFilesRequireManagedModule) return [];
  const violations = [];
  for (const relative of addedFiles) {
    const normalized = posix(relative);
    if (!isSourceFile(normalized) || TEST_LIKE.test(normalized)) continue;
    if (!policy.global.newFileScopes.some((scope) => normalized.startsWith(`${scope}/`))) continue;
    if (isException(policy, "unmanaged-new-file", path.resolve(cwd, relative), cwd)) continue;
    const module = moduleForFile(path.resolve(cwd, relative), policy);
    if (module?.managed) continue;
    violations.push(
      violation({
        cwd,
        rule: "unmanaged-new-file",
        file: path.resolve(cwd, relative),
        detail: module?.id ?? "unregistered",
        module,
        message: module
          ? `New file lands in unmanaged module ${module.id}; put it in a managed module, or register one for its directory with pnpm architecture:adopt <id> --root <dir>`
          : "New file does not belong to any registered module; register with pnpm architecture:adopt <id> --root <dir> before committing",
      }),
    );
  }
  return violations;
}
