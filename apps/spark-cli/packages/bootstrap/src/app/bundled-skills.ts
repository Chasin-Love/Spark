import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Logger, SkillRoot } from "@spark/contracts";
import { DYNAMIC_WORKFLOW_SKILL_NAME } from "@spark/contracts";
import { candidateBaseDirs } from "./bundled-plugins.js";

/**
 * The skill package bundled with the CLI (apps/spark-cli/packages/bundled-skills).
 *
 * It is not a plugin: not in the official market catalog, no enable/disable switch, cannot be uninstalled, and appears neither on the settings page nor in the `$` reference panel.
 * The tools of a product feature are registered by runtime, and the skills teaching the model to use these tools must be equally unremovable -
 * the root cause of the 2026-09-19 "/workflow disappeared" incident was exactly that the dynamic-workflows skill and the command both lived in
 * the user-uninstallable zcode-guide plugin (docs/dynamic-workflow/authoring.md "The `/workflow` command and the skill").
 *
 * The three runtime forms resolve to the same skills directory:
 * - Dev / Electron desktop: find `packages/bundled-skills` next to the entry along the official-plugin-style candidate directories, read in place, no copy.
 * - SEA binary: assets embedded under the `zcode-bundled-skills/` prefix, extracted on first launch by content hash into
 *   `<cli storage>/bundled-skills/<hash>/`; the directory name is the content identity, repeated starts are idempotent, and concurrency has only one winner.
 * - Remote host: prepare-prebuilds stages the directory next to the remote spark.cjs, same path as desktop.
 */

export const BUNDLED_SKILL_PACK_DIRECTORY_NAME = "bundled-skills";
export const BUNDLED_SKILL_PACK_SKILLS_DIRECTORY = "skills";
/** The gate and the skill package share one name: the constant lives in contracts (the core skill gate also reads it); here it is only re-exported. */
export { DYNAMIC_WORKFLOW_SKILL_NAME };

/** Every file in the skill package is a required asset: losing any one rejects the whole package, rather than installing a skill with a missing referenced file. */
export const BUNDLED_SKILL_PACK_REQUIRED_PATHS = [
  `skills/${DYNAMIC_WORKFLOW_SKILL_NAME}/SKILL.md`,
  `skills/${DYNAMIC_WORKFLOW_SKILL_NAME}/patterns.md`,
  `skills/${DYNAMIC_WORKFLOW_SKILL_NAME}/examples.md`,
] as const;

/** Same shape as the rootCandidates of official-plugin-definitions, covering the monorepo src/dist, cli/dist and desktop resources/glm layouts. */
const BUNDLED_SKILL_PACK_ROOT_CANDIDATES = [
  `packages/${BUNDLED_SKILL_PACK_DIRECTORY_NAME}`,
  `../${BUNDLED_SKILL_PACK_DIRECTORY_NAME}`,
  `../../${BUNDLED_SKILL_PACK_DIRECTORY_NAME}`,
  `../../../${BUNDLED_SKILL_PACK_DIRECTORY_NAME}`,
] as const;

export const SEA_BUNDLED_SKILL_ASSET_PREFIX = "zcode-bundled-skills/";
const SEA_BUNDLED_SKILL_MANIFEST_ASSET_KEY = `${SEA_BUNDLED_SKILL_ASSET_PREFIX}manifest.json`;
const SEED_MARKER_FILE = ".zcode-bundled-skills-seed.json";

/**
 * Listed after all plugin roots (the adapters plugin roots start from FIRST_PLUGIN_PRIORITY): same-named skills take the first by discovery order,
 * and same-named skills in user/project/plugin should all beat the bundled package, consistent with tier 7 bundled/system in skill.md "Priority".
 */
const BUNDLED_SKILL_ROOT_PRIORITY = 1_000_000;

interface SeaBundledSkillManifest {
  files: Array<{ mode?: number; path: string; sha256: string }>;
  hash: string;
  version: 1;
}

type SeaModule = typeof import("node:sea");

export interface ResolveBundledSkillRootsOptions {
  /** `getCliStorageRoot(storage.dir)`; only SEA extraction needs it. */
  cliStorageRoot: string;
  logger?: Logger;
}

export function resolveBundledSkillRoots(options: ResolveBundledSkillRootsOptions): SkillRoot[] {
  const packRoot =
    materializeSeaBundledSkillPack(options) ?? resolveFilesystemBundledSkillPackRoot();
  if (!packRoot) {
    // A missing bundled skill package means /workflow expansion leaves the model unable to load the skill. Not fatal (the tool description still carries the complete API),
    // but a diagnostic must be left, or the symptom is only "the scripts the model writes got worse".
    options.logger?.warn("Bundled skill pack unavailable", {
      module: "bootstrap.bundled_skills",
      requiredPaths: [...BUNDLED_SKILL_PACK_REQUIRED_PATHS],
    });
    return [];
  }
  return [
    {
      path: join(packRoot, BUNDLED_SKILL_PACK_SKILLS_DIRECTORY),
      priority: BUNDLED_SKILL_ROOT_PRIORITY,
      scope: "system",
      source: "bundled",
    },
  ];
}

export function findMissingBundledSkillPackPaths(packRoot: string): string[] {
  return BUNDLED_SKILL_PACK_REQUIRED_PATHS.filter(
    (requiredPath) => !existsSync(join(packRoot, ...requiredPath.split("/"))),
  );
}

function resolveFilesystemBundledSkillPackRoot(): string | undefined {
  for (const baseDir of candidateBaseDirs()) {
    for (const relativePath of BUNDLED_SKILL_PACK_ROOT_CANDIDATES) {
      const packRoot = resolve(baseDir, relativePath);
      if (
        existsSync(join(packRoot, BUNDLED_SKILL_PACK_SKILLS_DIRECTORY)) &&
        findMissingBundledSkillPackPaths(packRoot).length === 0
      ) {
        return packRoot;
      }
    }
  }
  return undefined;
}

function materializeSeaBundledSkillPack(
  options: ResolveBundledSkillRootsOptions,
): string | undefined {
  const sea = getSeaModule();
  if (!sea?.isSea()) return undefined;
  const manifest = readSeaManifest(sea);
  if (!manifest) return undefined;

  const packsRoot = join(options.cliStorageRoot, BUNDLED_SKILL_PACK_DIRECTORY_NAME);
  const targetRoot = join(packsRoot, manifest.hash);
  if (isSeedComplete(targetRoot, manifest.hash)) return targetRoot;

  // The directory name is the content hash: write into a unique temp directory then rename; a rename failure with the target already complete means a concurrent winner arrived first,
  // reuse directly; other failures fall back to any already-complete old package (skills stay usable even if the disk drops mid-upgrade).
  const temporaryRoot = `${targetRoot}.tmp-${process.pid}-${Date.now()}`;
  try {
    mkdirSync(temporaryRoot, { recursive: true });
    for (const file of manifest.files) {
      const bytes = Buffer.from(sea.getRawAsset(`${SEA_BUNDLED_SKILL_ASSET_PREFIX}${file.path}`));
      if (hashBytes(bytes) !== file.sha256) {
        throw new Error(`Bundled skill asset hash mismatch: ${file.path}`);
      }
      const outputPath = join(temporaryRoot, ...file.path.split("/"));
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, bytes, { mode: file.mode ?? 0o644 });
    }
    writeFileSync(
      join(temporaryRoot, SEED_MARKER_FILE),
      JSON.stringify({ hash: manifest.hash, version: 1 }, null, 2),
    );
    mkdirSync(packsRoot, { recursive: true });
    renameSync(temporaryRoot, targetRoot);
    return targetRoot;
  } catch (error) {
    rmSync(temporaryRoot, { force: true, recursive: true });
    if (isSeedComplete(targetRoot, manifest.hash)) return targetRoot;
    const fallbackRoot = findUsableSeededPack(packsRoot);
    options.logger?.warn("Bundled skill pack seed degraded", {
      error: error instanceof Error ? error.message : String(error),
      fallbackRoot,
      module: "bootstrap.bundled_skills",
      targetRoot,
    });
    return fallbackRoot;
  }
}

function isSeedComplete(targetRoot: string, expectedHash: string): boolean {
  try {
    const marker = JSON.parse(readFileSync(join(targetRoot, SEED_MARKER_FILE), "utf8")) as {
      hash?: unknown;
    };
    if (marker.hash !== expectedHash) return false;
  } catch {
    return false;
  }
  return findMissingBundledSkillPackPaths(targetRoot).length === 0;
}

function findUsableSeededPack(packsRoot: string): string | undefined {
  let entries;
  try {
    entries = readdirSync(packsRoot, { withFileTypes: true });
  } catch {
    return undefined;
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.includes(".tmp-"))
    .map((entry) => join(packsRoot, entry.name))
    .find((packRoot) => {
      try {
        const marker = JSON.parse(readFileSync(join(packRoot, SEED_MARKER_FILE), "utf8")) as {
          hash?: unknown;
        };
        return typeof marker.hash === "string" && isSeedComplete(packRoot, marker.hash);
      } catch {
        return false;
      }
    });
}

function readSeaManifest(sea: SeaModule): SeaBundledSkillManifest | undefined {
  try {
    const manifest = JSON.parse(
      sea.getAsset(SEA_BUNDLED_SKILL_MANIFEST_ASSET_KEY, "utf8"),
    ) as SeaBundledSkillManifest;
    return manifest.version === 1 &&
      typeof manifest.hash === "string" &&
      Array.isArray(manifest.files)
      ? manifest
      : undefined;
  } catch {
    return undefined;
  }
}

function getSeaModule(): SeaModule | undefined {
  const getBuiltinModule = process.getBuiltinModule as ((id: "node:sea") => SeaModule) | undefined;
  try {
    return getBuiltinModule?.("node:sea");
  } catch {
    return undefined;
  }
}

function hashBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
