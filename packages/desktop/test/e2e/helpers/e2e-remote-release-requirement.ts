import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import { SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME } from "@spark/shared";

/**
 * The sole criterion for whether this round needs an SSH remote release (mock-cdn/releases/<version>): a scheduled spec
 * directly or indirectly imports one of the modules below (relative to packages/desktop). Spec:
 * docs/testing/conversation-session-automatic-e2e-ci.md, "SSH remote assets auto-preparation".
 *
 * Reason: it used to look only at whether the runner had SSH environment variables configured. CI's SSH credentials are project-level variables, so an MR
 * touching only ordinary specs also triggered a remote release rebuild on all platforms; judging by filename or a list misses cases that reach SSH indirectly through helpers.
 */
export const REMOTE_RELEASE_CONSUMER_MODULES = [
  // The single entry point of SSH target config; every case connecting SSH goes through it.
  "test/e2e/helpers/ssh-remote-p0.ts",
  // The helpers below directly read this round's staged release.
  "test/e2e/helpers/remote-restart-stale-daemon.ts",
  "test/e2e/helpers/source-server-update-fixture.ts",
  "test/e2e/helpers/ssh-version-policy-fixture.ts",
] as const;

/** The directory issued via runnerEnv after the onPrepare stage remote release; the worker fallback recognizes only it. */
export const REMOTE_RELEASE_DIR_ENV = "SPARK_E2E_REMOTE_RELEASE_DIR";

// Covers `import x from`, `import type x from`, `export x from`, `import "x"` and `import("x")`.
// Type imports are not distinguished: over-preparing is harmless, under-preparing fails the case at the fallback.
const IMPORT_SPECIFIER_PATTERN =
  /(?:\b(?:import|export)\b[^"'`;]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu;

export async function listSpecsRequiringRemoteRelease({
  desktopDir,
  specFiles,
  readText = (path: string) => readFile(path, "utf8"),
}: {
  desktopDir: string;
  /** The spec path relative to desktopDir, i.e. resolveE2EScheduledSpecFiles' output. */
  specFiles: string[];
  readText?: (path: string) => Promise<string>;
}): Promise<string[]> {
  const e2eRoot = resolve(desktopDir, "test/e2e");
  const consumers = new Set(
    REMOTE_RELEASE_CONSUMER_MODULES.map((path) => resolve(desktopDir, path)),
  );
  // Build the full import graph first, then search backward from consumers. When recursing module by module with await, a circular import waits on its own
  // unfinished Promise and deadlocks; and with multiple specs traversing in parallel, recording "in progress" as false misjudges again.
  const importsByFile = new Map<string, string[]>();
  let frontier = specFiles.map((spec) => resolve(desktopDir, spec));
  while (frontier.length > 0) {
    const pending = [...new Set(frontier)].filter((file) => !importsByFile.has(file));
    for (const file of pending) importsByFile.set(file, []);
    const parsed = await Promise.all(
      pending.map(async (file) => {
        // A consumer is itself a terminal and needs no reading.
        if (consumers.has(file)) return [];
        try {
          return [...(await readText(file)).matchAll(IMPORT_SPECIFIER_PATTERN)]
            .map((match) => resolveE2EModule(match[1]!, file, desktopDir, e2eRoot))
            .filter((target): target is string => target !== null);
        } catch {
          // An unresolvable path does not affect the decision; a real miss fails at the worker fallback.
          return [];
        }
      }),
    );
    pending.forEach((file, index) => importsByFile.set(file, parsed[index]!));
    frontier = parsed.flat();
  }

  const importers = new Map<string, string[]>();
  for (const [file, targets] of importsByFile) {
    for (const target of targets) importers.set(target, [...(importers.get(target) ?? []), file]);
  }
  const reaching = new Set<string>();
  const queue = [...consumers];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (reaching.has(file)) continue;
    reaching.add(file);
    queue.push(...(importers.get(file) ?? []));
  }
  return specFiles.filter((spec) => reaching.has(resolve(desktopDir, spec)));
}

/** Only follows relative paths inside test/e2e and the #e2e/* alias (package.json imports); packages and #src do not affect the decision. */
function resolveE2EModule(
  specifier: string,
  fromFile: string,
  desktopDir: string,
  e2eRoot: string,
): string | null {
  let base: string;
  if (specifier.startsWith("#e2e/")) base = resolve(desktopDir, "test/e2e", specifier.slice(5));
  else if (specifier.startsWith(".")) base = resolve(dirname(fromFile), specifier);
  else return null;
  if (relative(e2eRoot, base).startsWith("..")) return null;
  // Whether the source writes a .js suffix or none, the actual files are all .ts.
  return base.endsWith(".ts") ? base : `${base.replace(/\.js$/u, "")}.ts`;
}

/**
 * Fallback: called by the SSH config entry after reading the config. When the import decision misses a case, onPrepare did not prepare the release,
 * and failing directly here avoids the case running with a stale or missing artifact to a point far from the root cause.
 * Uses existsSync: the caller read*SSHRuntimeConfig is a synchronous API called directly by 160+ cases.
 */
export function assertRemoteReleaseStaged(
  caseMarker: string,
  env: Record<string, string | undefined> = process.env,
): void {
  // Packaged apps use the release source configured in the package, do not read mock-cdn, and onPrepare does not stage either.
  if (env.SPARK_E2E_PACKAGED_APP_PATH?.trim()) return;
  const releaseDir = env[REMOTE_RELEASE_DIR_ENV]?.trim();
  if (releaseDir && existsSync(join(releaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME)))
    return;
  throw new Error(
    `${caseMarker}: 该 spec 需要 remote release，但 onPrepare 没有准备（${REMOTE_RELEASE_DIR_ENV}=${releaseDir ?? ""}）。` +
      `检查它是否 import 了 ${REMOTE_RELEASE_CONSUMER_MODULES.join("、")} 之一（见 e2e-remote-release-requirement.ts）`,
  );
}
