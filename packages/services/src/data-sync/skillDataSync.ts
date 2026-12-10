import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import type {
  DataSyncImportItem,
  DataSyncImportResultItem,
  DataSyncListItem,
  SkillDataSyncPayload,
} from "@spark/shared";
import { pathExists, updateJsonObjectFile } from "#src/fs/atomicFileUtils.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { checkRemoteSyncDirectoriesWriteAccess } from "#src/remote-sync/remoteSyncWriteAccess.js";
import {
  createSkillSyncArchive,
  extractSkillSyncArchive,
} from "#src/skill-sync/skillSyncArchive.js";
import { createSkillSyncSizeLimitError } from "#src/skill-sync/skillSyncErrors.js";
import { resolveSkillSyncPathWithin } from "#src/skill-sync/skillSyncPath.js";
import {
  collectUserSkillCandidates,
  getUserForgeSkillRoot,
  normalizeSkillNameKey,
  parseSkillMetadata,
  readSkillFileOrNull,
  resolveUserHomeDir,
} from "#src/skill-sync/skillSyncService.js";
import type { IDataSyncCategoryService } from "./contract.js";
import {
  hashDirectoryContent,
  hasSymlinkWithin,
  isPathWithin,
  scanDirectoryContent,
} from "./directoryContent.js";
import { errorMessage } from "./syncUtils.js";

const logger = createServiceLogger("skill-data-sync");

const SKILL_FILE_NAME = "SKILL.md";
const SKILL_META_FILE_NAME = "_meta.json";

interface ResolvedUserSkill {
  key: string;
  name: string;
  description: string;
  directoryName: string;
  /** Skill directory (may be a symlink path). */
  directoryPath: string;
  skillFilePath: string;
  location: "forge" | "agents";
  /** The skill directory or an ancestor directory of it within the skill root is a symlink. */
  isSymlink: boolean;
}

function getCliConfigPath(): string {
  return join(resolveUserHomeDir(), ".spark", "cli", "config.json");
}

function normalizeSkillConfigPath(path: string): string {
  return path.replaceAll("\\", "/");
}

/** User-level skills aligned by normalized name; on the same name, keep the first in the candidate ordering (`.spark` first). */
async function resolveUserSkills(): Promise<Map<string, ResolvedUserSkill>> {
  const forgeRoot = getUserForgeSkillRoot();
  const result = new Map<string, ResolvedUserSkill>();
  for (const candidate of await collectUserSkillCandidates()) {
    const key = normalizeSkillNameKey(candidate.name);
    if (result.has(key)) continue;
    const directoryPath = dirname(candidate.path);
    const location = isPathWithin(forgeRoot, directoryPath) ? "forge" : "agents";
    result.set(key, {
      key,
      name: candidate.name,
      description: candidate.description,
      directoryName: candidate.directoryName,
      directoryPath,
      skillFilePath: candidate.path,
      location,
      isSymlink: location === "forge" ? await hasSymlinkWithin(forgeRoot, directoryPath) : false,
    });
  }
  return result;
}

/** Read-only display: when config.json is corrupted, treat it as an empty config. Writes go through updateJsonObjectFile. */
async function readSkillEnabledOverrides(): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(await readFile(getCliConfigPath(), "utf-8")) as unknown;
    const skills =
      parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).skills : undefined;
    return skills && typeof skills === "object" ? (skills as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isSkillEnabled(overrides: Record<string, unknown>, skillFilePath: string): boolean {
  const override = overrides[normalizeSkillConfigPath(skillFilePath)];
  return !(
    override &&
    typeof override === "object" &&
    (override as Record<string, unknown>).enable === false
  );
}

/** The version is taken only from the skill store install metadata (_meta.json); when absent, versions are not compared. */
async function readSkillStoreVersion(directoryPath: string): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(join(directoryPath, SKILL_META_FILE_NAME), "utf-8"),
    ) as unknown;
    const version =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>).version
        : undefined;
    return typeof version === "string" && version.trim() ? version.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Skills already written to the target side in this import: source relative directory (`/`-separated) -> target-side landing directory. */
interface PlacedSkill {
  directoryName: string;
  path: string;
}

function directoryDepth(directoryName: string | undefined): number {
  return directoryName ? directoryName.split("/").length : 0;
}

/** The nearest already-landed skill whose source directory contains `directoryName`. */
function findPlacedAncestor(
  placed: readonly PlacedSkill[],
  directoryName: string,
): PlacedSkill | undefined {
  let nearest: PlacedSkill | undefined;
  for (const candidate of placed) {
    if (
      directoryName.startsWith(`${candidate.directoryName}/`) &&
      (!nearest || candidate.directoryName.length > nearest.directoryName.length)
    ) {
      nearest = candidate;
    }
  }
  return nearest;
}

/** The nearest skill on the same side whose directory contains the `skill` directory (the list's parentKey). */
function findParentSkill(
  skill: ResolvedUserSkill,
  skills: readonly ResolvedUserSkill[],
): ResolvedUserSkill | undefined {
  let nearest: ResolvedUserSkill | undefined;
  for (const other of skills) {
    if (
      other !== skill &&
      isPathWithin(other.directoryPath, skill.directoryPath) &&
      (!nearest || isPathWithin(nearest.directoryPath, other.directoryPath))
    ) {
      nearest = other;
    }
  }
  return nearest;
}

export function createSkillDataSyncMethods(options: {
  maxItemBytes: number;
}): IDataSyncCategoryService<SkillDataSyncPayload> {
  const { maxItemBytes } = options;

  async function listItem(
    skill: ResolvedUserSkill,
    overrides: Record<string, unknown>,
    parentKey: string | undefined,
  ): Promise<DataSyncListItem> {
    const contentRoot = await realpath(skill.directoryPath);
    const [scan, version] = await Promise.all([
      scanDirectoryContent(contentRoot),
      readSkillStoreVersion(contentRoot),
    ]);
    return {
      key: skill.key,
      name: skill.name,
      description: skill.description,
      ...(parentKey ? { parentKey } : {}),
      ...(version ? { version } : {}),
      signature: { fileCount: scan.fileCount, totalBytes: scan.totalBytes },
      enabled: isSkillEnabled(overrides, skill.skillFilePath),
      ...(scan.totalBytes > maxItemBytes
        ? { exportBlockedReason: "size-limit" as const }
        : scan.containsSymlink
          ? { exportBlockedReason: "contains-symlink" as const }
          : {}),
      ...(skill.location === "agents"
        ? { overwriteBlockedReason: "compat-directory" as const }
        : skill.isSymlink
          ? { overwriteBlockedReason: "target-symlink" as const }
          : {}),
    };
  }

  /** Over-limit items do not compute a hash (performance measure 3). */
  async function hashSkill(skill: ResolvedUserSkill): Promise<string | undefined> {
    const contentRoot = await realpath(skill.directoryPath);
    const scan = await scanDirectoryContent(contentRoot);
    return scan.totalBytes > maxItemBytes ? undefined : await hashDirectoryContent(contentRoot);
  }

  async function importOne(params: {
    item: DataSyncImportItem;
    index: number;
    payloadItem: SkillDataSyncPayload["items"][number] | undefined;
    incomingRoot: string;
    tempRoot: string;
    targetRoot: string;
    current: Map<string, ResolvedUserSkill>;
    /** The nearest ancestor already written to the target side in this import whose source directory contains this item's directory. */
    placedAncestor: PlacedSkill | undefined;
    /** Called when restoring the backup fails: the temp directory holds the original content and must not be deleted. */
    keepTempRoot: () => void;
  }): Promise<DataSyncImportResultItem & { createdPath?: string }> {
    const { item, payloadItem, current, placedAncestor } = params;
    const failed = (error: string) => ({ key: item.key, status: "failed" as const, error });
    if (!payloadItem) return failed("skill is missing from the sync payload");
    // This item's directory is inside an already-landed ancestor: the files were written along with the ancestor directory, and location = ancestor landing path + relative path.
    const followedPath = placedAncestor
      ? resolveSkillSyncPathWithin(
          placedAncestor.path,
          payloadItem.directoryName.slice(placedAncestor.directoryName.length + 1),
        )
      : undefined;
    const extractedPath =
      followedPath ?? resolveSkillSyncPathWithin(params.incomingRoot, payloadItem.directoryName);
    const content = await readSkillFileOrNull(join(extractedPath, SKILL_FILE_NAME));
    if (content === null) return failed("SKILL.md is missing");
    // Fix: the default name used to take the full directoryName (such as `group/plain`), while the scan side takes the last segment of the directory (`plain`),
    // so for a nested skill with no frontmatter name the key could never match, and import always failed. Now both sides take the last segment; the key check is kept.
    const metadata = parseSkillMetadata(content, posix.basename(payloadItem.directoryName));
    if (normalizeSkillNameKey(metadata.name) !== item.key) {
      return failed("skill name does not match the sync key");
    }
    const existing = current.get(item.key);

    if (followedPath) {
      // The target side already had this skill (in another directory): do not overwrite it; the copy written along with the ancestor stays in the ancestor directory.
      if (existing) {
        return failed(
          `written along with its parent skill, but the target already has this skill at ${existing.directoryPath}; it was not overwritten`,
        );
      }
      return { key: item.key, status: "created", createdPath: followedPath };
    }

    if (item.mode === "createOnly") {
      // A skill with the same name appeared on the target side after the list loaded: do not write, and hint to refresh and retry.
      if (existing) return { key: item.key, status: "conflict" };
      const targetPath = resolveSkillSyncPathWithin(params.targetRoot, payloadItem.directoryName);
      // Fix: it used to check with the synchronous existsSync first and then rename. existsSync follows symlinks, so a dangling symlink was taken as a free slot;
      // there was also a race between the check and the write. Now rename directly: when the target is a non-empty directory, file or symlink, rename fails,
      // and after failure use lstat to judge whether it is "already occupied" (an empty directory is replaced directly, with no content to lose in it).
      try {
        await mkdir(dirname(targetPath), { recursive: true });
        await rename(extractedPath, targetPath);
        return { key: item.key, status: "created", createdPath: targetPath };
      } catch (error) {
        if (await pathExists(targetPath))
          return failed(`target path already exists: ${targetPath}`);
        return failed(errorMessage(error));
      }
    }

    if (!existing) return { key: item.key, status: "conflict" };
    if (existing.location !== "forge" || existing.isSymlink) {
      return failed(`target cannot be overwritten: ${existing.directoryPath}`);
    }
    // Fix: overwrite is a whole-directory replacement, and it used not to check other skills nested in that directory on the target side (for example parent/child),
    // after the replacement those independent entries were deleted, or rewritten by the source version (when the source also has child but the user did not tick child).
    // The parent directory hash includes subdirectories, so expectedTargetHash cannot prevent it. Now reject before the hash check: the item fails, and the directory is untouched.
    const nested = [...current.values()].find(
      (skill) => skill !== existing && isPathWithin(existing.directoryPath, skill.directoryPath),
    );
    if (nested) {
      return failed(`target directory contains another skill: ${nested.directoryPath}`);
    }
    const currentHash = await hashDirectoryContent(existing.directoryPath);
    if (!item.expectedTargetHash || currentHash !== item.expectedTargetHash) {
      return { key: item.key, status: "conflict" };
    }
    // Overwrite: the new directory is already extracted in a temp directory on the same disk; rename the original directory to a backup first, then swap the new directory in.
    // When swapping in fails, move the backup back to its original place, leaving the target as it was; on success the backup is deleted along with the temp directory.
    const backupPath = join(params.tempRoot, `backup-${params.index}`);
    try {
      await rename(existing.directoryPath, backupPath);
    } catch (error) {
      return failed(errorMessage(error));
    }
    try {
      await rename(extractedPath, existing.directoryPath);
      return { key: item.key, status: "updated" };
    } catch (error) {
      const message = errorMessage(error);
      try {
        await rename(backupPath, existing.directoryPath);
      } catch (restoreError) {
        // Fix: when restore failed, the exception used to be thrown directly, finally deleted the temp directory, and the backup (original content) was lost with it.
        // Now the temp directory is kept, and the item fails with the reason stating the backup location, leaving the user to restore manually.
        params.keepTempRoot();
        logger.error(undefined, "The skill overwrite failed and restoring the backup failed, keeping the backup", {
          target: existing.directoryPath,
          backupPath,
          error: message,
          restoreError: errorMessage(restoreError),
        });
        return failed(
          `${message}; restoring the original failed, original content kept at ${backupPath}`,
        );
      }
      return failed(message);
    }
  }

  return {
    async listSyncItems() {
      const [skills, overrides] = await Promise.all([
        resolveUserSkills(),
        readSkillEnabledOverrides(),
      ]);
      const all = [...skills.values()];
      return {
        items: await Promise.all(
          all.map((skill) => listItem(skill, overrides, findParentSkill(skill, all)?.key)),
        ),
        homeDir: resolveUserHomeDir(),
      };
    },

    async getSyncContentHashes(params) {
      const skills = await resolveUserSkills();
      const hashes: Record<string, string> = {};
      await Promise.all(
        params.keys.map(async (key) => {
          const skill = skills.get(key);
          const hash = skill ? await hashSkill(skill) : undefined;
          if (hash) hashes[key] = hash;
        }),
      );
      return { hashes };
    },

    async checkSyncWriteAccess() {
      return await checkRemoteSyncDirectoriesWriteAccess([
        getUserForgeSkillRoot(),
        dirname(getCliConfigPath()),
      ]);
    },

    async exportSyncItems(params) {
      const [skills, overrides] = await Promise.all([
        resolveUserSkills(),
        readSkillEnabledOverrides(),
      ]);
      const selected = params.keys.map((key) => {
        const skill = skills.get(key);
        if (!skill) throw new Error(`skill sync item not found: ${key}`);
        return skill;
      });
      // Fix (F2): when a parent skill and a child skill were both selected, the child directory used to be packed separately once more, duplicating the child skill's bytes in the archive.
      // The child skill's files are already in the ancestor directory; now only the top-most selected directory is packed, and the payload items still list all selected items.
      const packed = selected.filter(
        (skill) =>
          !selected.some(
            (other) => other !== skill && isPathWithin(other.directoryPath, skill.directoryPath),
          ),
      );
      const entries = await Promise.all(
        packed.map(async (skill) => {
          const sourcePath = await realpath(skill.directoryPath);
          const scan = await scanDirectoryContent(sourcePath);
          if (scan.totalBytes > maxItemBytes) {
            throw createSkillSyncSizeLimitError({
              actualBytes: scan.totalBytes,
              maxBytes: maxItemBytes,
              phase: "selected-content",
            });
          }
          return { sourcePath, archivePath: skill.directoryName };
        }),
      );
      const archive = await createSkillSyncArchive(entries);
      if (archive.byteLength > maxItemBytes) {
        throw createSkillSyncSizeLimitError({
          actualBytes: archive.byteLength,
          maxBytes: maxItemBytes,
          phase: "archive",
        });
      }
      return {
        archive,
        sourceHomeDir: resolveUserHomeDir(),
        items: selected.map((skill) => ({
          key: skill.key,
          name: skill.name,
          directoryName: skill.directoryName,
          enabled: isSkillEnabled(overrides, skill.skillFilePath),
        })),
      };
    },

    async importSyncItems(params) {
      if (params.payload.archive.byteLength > maxItemBytes) {
        throw createSkillSyncSizeLimitError({
          actualBytes: params.payload.archive.byteLength,
          maxBytes: maxItemBytes,
          phase: "archive",
        });
      }
      const targetRoot = getUserForgeSkillRoot();
      await mkdir(targetRoot, { recursive: true });
      // The temp directory is placed inside the skill root, ensuring it is on the same disk as the target, so rename is an atomic replacement. Dot directories are not read by the skill scan.
      const tempRoot = join(targetRoot, `.sync-tmp-${randomUUID()}`);
      const incomingRoot = join(tempRoot, "incoming");
      let keepTempRoot = false;
      try {
        await extractSkillSyncArchive(params.payload.archive, incomingRoot, {
          maxExtractedBytes: maxItemBytes,
        });
        const current = await resolveUserSkills();
        const payloadByKey = new Map(params.payload.items.map((item) => [item.key, item]));
        const results: Array<DataSyncImportResultItem & { createdPath?: string }> = [];
        // Fix (F2): each item used to rename its own subtree from the same extracted tree in the incoming order. When the source is nested
        // (parent and parent/child pushed together): handling child first creates target/parent, and then parent's rename to a non-empty directory fails;
        // handling parent first takes child's files away, and child fails for not finding SKILL.md. The service is the boundary and does not depend on UI order:
        // now process by source directory level, ancestors before descendants, and record the ancestors already landed; when a descendant is inside a landed ancestor,
        // its files were already written along with the ancestor, and the result is confirmed by "ancestor landing path + relative path" (see importOne).
        const placed: PlacedSkill[] = [];
        const ordered = [...params.items.entries()].sort(
          ([, left], [, right]) =>
            directoryDepth(payloadByKey.get(left.key)?.directoryName) -
            directoryDepth(payloadByKey.get(right.key)?.directoryName),
        );
        for (const [index, item] of ordered) {
          const payloadItem = payloadByKey.get(item.key);
          const result = await importOne({
            item,
            index,
            payloadItem,
            incomingRoot,
            tempRoot,
            targetRoot,
            current,
            placedAncestor: payloadItem
              ? findPlacedAncestor(placed, payloadItem.directoryName)
              : undefined,
            keepTempRoot: () => {
              keepTempRoot = true;
            },
          });
          results[index] = result;
          const placedPath =
            result.status === "created"
              ? result.createdPath
              : result.status === "updated"
                ? current.get(item.key)?.directoryPath
                : undefined;
          if (payloadItem && placedPath) {
            placed.push({ directoryName: payloadItem.directoryName, path: placedPath });
          }
        }
        await applyCreatedEnabledState(results, payloadByKey);
        return { results: results.map(({ createdPath: _createdPath, ...result }) => result) };
      } finally {
        if (!keepTempRoot) await rm(tempRoot, { recursive: true, force: true });
      }
    },
  };
}

/**
 * Enabled state: a newly created item carries the source's enabled state, with the key converted to the target-side SKILL.md path; updated items are left alone, keeping the target side's state.
 * When writing config.json fails (for example a corrupted file), delete the directories of newly created items that need a state write and mark them failed, so no skill with the wrong state appears on the remote.
 *
 * Fix: it used to write `{ enable: false }` only for newly created items disabled at the source; an `enable:false` left on the target side at the same path (for example left by a previously deleted
 * skill) was not cleared, so a newly created item enabled at the source was still disabled on the remote, and the list hash does not include the enabled state, so it still showed "Synced".
 * Now consistent with subagentDataSync: first read the target side's current override, and handle only newly created items whose source state differs from the target state
 * (source disabled -> write `{ enable: false }`; source enabled -> delete that key, the on state is not persisted, see writeSkillEnabledMap of skillsService).
 * Newly created items enabled at the source with no leftover do not write config: when the file is corrupted it is read as all enabled, and these items are created as usual.
 */
async function applyCreatedEnabledState(
  results: Array<DataSyncImportResultItem & { createdPath?: string }>,
  payloadByKey: Map<string, SkillDataSyncPayload["items"][number]>,
): Promise<void> {
  const overrides = await readSkillEnabledOverrides();
  const entries = results.flatMap((result) => {
    if (result.status !== "created" || !result.createdPath) return [];
    const skillFilePath = join(result.createdPath, SKILL_FILE_NAME);
    const disabled = payloadByKey.get(result.key)?.enabled === false;
    return disabled === !isSkillEnabled(overrides, skillFilePath)
      ? []
      : [{ result, configKey: normalizeSkillConfigPath(skillFilePath), disabled }];
  });
  if (entries.length === 0) return;
  try {
    await updateJsonObjectFile(getCliConfigPath(), (config) => {
      const next = { ...config };
      const skills =
        config.skills && typeof config.skills === "object" && !Array.isArray(config.skills)
          ? { ...(config.skills as Record<string, unknown>) }
          : {};
      for (const { configKey, disabled } of entries) {
        if (disabled) skills[configKey] = { enable: false };
        else delete skills[configKey];
      }
      if (Object.keys(skills).length > 0) next.skills = skills;
      else delete next.skills;
      return next;
    });
  } catch (error) {
    const removed = entries.map(({ result }) => result.createdPath!);
    for (const { result } of entries) {
      await rm(result.createdPath!, { recursive: true, force: true });
      result.status = "failed";
      result.error = errorMessage(error);
    }
    // Child newly created items written along with a deleted ancestor directory no longer have their files either, and are likewise marked failed.
    for (const result of results) {
      if (
        result.status === "created" &&
        result.createdPath &&
        removed.some((path) => isPathWithin(path, result.createdPath!))
      ) {
        result.status = "failed";
        result.error = errorMessage(error);
      }
    }
  }
}
