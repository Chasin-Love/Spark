import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type {
  CommandDataSyncPayload,
  DataSyncImportItem,
  DataSyncImportResultItem,
  DataSyncListItem,
} from "@spark/shared";
import { CommandFileParser } from "#src/commands/commandFileParser.js";
import {
  readCommandEnabledOverridesFromUserConfig,
  setUserCommandEnabledOverrides,
} from "#src/commands/commandsService.js";
import { pathExists, writeFileAtomically } from "#src/fs/atomicFileUtils.js";
import { checkRemoteSyncDirectoriesWriteAccess } from "#src/remote-sync/remoteSyncWriteAccess.js";
import { resolveUserHomeDir } from "#src/subagents/subagentStorage.js";
import type { IDataSyncCategoryService } from "./contract.js";
import { errorMessage } from "./syncUtils.js";

const COMMAND_EXTENSION = /\.md$/iu;

type CommandRootSource = "forge" | "agents";

interface ResolvedUserCommand {
  key: string;
  name: string;
  description?: string;
  /** Path relative to the command root directory, `/`-separated, case preserved. */
  relativePath: string;
  filePath: string;
  source: CommandRootSource;
  isSymlink: boolean;
  content: Buffer;
}

function commandsRoot(source: CommandRootSource): string {
  return join(resolveUserHomeDir(), source === "forge" ? ".spark" : ".agents", "commands");
}

function hashContent(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Alignment key: the relative path with `.md` removed, lowercased (the CLI runtime dedupes by lowercase command name, so differing case is the same command). */
function toCommandKey(relativePath: string): string {
  return `/${relativePath.replace(COMMAND_EXTENSION, "")}`.toLowerCase();
}

/** Recursively collects `.md` files, skipping entries starting with `.`; uses lstat and does not enter symlinked directories (consistent with the settings service's scan rule). */
async function collectCommandFiles(
  dir: string,
): Promise<Array<{ path: string; isSymlink: boolean }>> {
  let entries: string[];
  try {
    entries = (await readdir(dir)).sort();
  } catch {
    return [];
  }
  const files: Array<{ path: string; isSymlink: boolean }> = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const path = join(dir, entry);
    let stat;
    try {
      stat = await lstat(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      files.push(...(await collectCommandFiles(path)));
    } else if (COMMAND_EXTENSION.test(entry)) {
      files.push({ path, isSymlink: stat.isSymbolicLink() });
    }
  }
  return files;
}

/**
 * This side's user commands: `~/.spark/commands` and `~/.agents/commands` merged, consistent with the CLI runtime,
 * and on the same key `.spark` takes priority (the first scanned wins).
 */
async function resolveUserCommands(): Promise<Map<string, ResolvedUserCommand>> {
  const commands = new Map<string, ResolvedUserCommand>();
  for (const source of ["forge", "agents"] as const) {
    const root = commandsRoot(source);
    for (const file of await collectCommandFiles(root)) {
      const relativePath = relative(root, file.path)
        .split(/[\\/]+/u)
        .join("/");
      const key = toCommandKey(relativePath);
      if (commands.has(key)) continue;
      let content: Buffer;
      try {
        content = await readFile(file.path);
      } catch {
        continue; // Dangling symlink or no permission: skip
      }
      const parsed = CommandFileParser.parseCommandFile(content.toString("utf-8"), file.path);
      if (!parsed) continue;
      commands.set(key, {
        key,
        name: `/${relativePath.replace(COMMAND_EXTENSION, "")}`,
        ...(parsed.description ? { description: parsed.description } : {}),
        relativePath,
        filePath: file.path,
        source,
        isSymlink: file.isSymlink,
        content,
      });
    }
  }
  return commands;
}

/** Validates a relative path from the peer: only plain segments are allowed, ending with `.md`, and consistent with the key. */
function resolvePayloadSegments(relativePath: string, key: string): string[] | null {
  const segments = relativePath.split("/");
  if (segments.some((segment) => !segment || segment.startsWith(".") || /[\\:]/u.test(segment))) {
    return null;
  }
  if (!COMMAND_EXTENSION.test(relativePath) || toCommandKey(relativePath) !== key) return null;
  return segments;
}

type ImportResult = DataSyncImportResultItem & { createdPath?: string };

async function importOne(
  item: DataSyncImportItem,
  payloadItem: CommandDataSyncPayload["items"][number] | undefined,
  current: Map<string, ResolvedUserCommand>,
): Promise<ImportResult> {
  const failed = (error: string) => ({ key: item.key, status: "failed" as const, error });
  if (!payloadItem) return failed("command is missing from the sync payload");
  const segments = resolvePayloadSegments(payloadItem.relativePath, item.key);
  if (!segments) return failed(`invalid command path: ${payloadItem.relativePath}`);
  const content = Buffer.from(payloadItem.content);
  const existing = current.get(item.key);
  try {
    if (item.mode === "createOnly") {
      // A command with the same key (in either directory) appeared on the target side after the list loaded: do not write, and hint to refresh and retry.
      if (existing) return { key: item.key, status: "conflict" };
      const targetPath = join(commandsRoot("forge"), ...segments);
      if (await pathExists(targetPath)) return failed(`target path already exists: ${targetPath}`);
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFileAtomically(targetPath, content);
      return { key: item.key, status: "created", createdPath: targetPath };
    }
    if (!existing || !item.expectedTargetHash) return { key: item.key, status: "conflict" };
    // Server-side fallback: compatible directories and symlink targets are not overwritten (the list already marks them as unable to sync).
    if (existing.source === "agents") {
      return failed(`target command is in ~/.agents/commands: ${existing.filePath}`);
    }
    if (existing.isSymlink) return failed(`target command is a symlink: ${existing.filePath}`);
    if (hashContent(existing.content) !== item.expectedTargetHash) {
      return { key: item.key, status: "conflict" };
    }
    const { mode } = await lstat(existing.filePath);
    await writeFileAtomically(existing.filePath, content, mode);
    return { key: item.key, status: "updated" };
  } catch (error) {
    return failed(errorMessage(error));
  }
}

/**
 * Enable override: `command[<absolute file path>]` of `config.json`. A newly created item writes the source's enabled state by the target-side path
 * (a disabled override left on the target side at the same path is also corrected to the source state); updated items are left alone, keeping the target side's state.
 * When writing fails (for example a corrupted config.json), delete the file newly created in this run and mark it failed, so no command with the wrong state appears on the remote.
 */
async function applyCreatedEnabledState(
  results: ImportResult[],
  payloadByKey: Map<string, CommandDataSyncPayload["items"][number]>,
): Promise<void> {
  const overrides = await readCommandEnabledOverridesFromUserConfig();
  const entries = results.flatMap((result) => {
    if (result.status !== "created" || !result.createdPath) return [];
    const enabled = payloadByKey.get(result.key)?.enabled !== false;
    const current = overrides.get(result.createdPath) ?? true;
    return enabled === current ? [] : [{ result, filePath: result.createdPath, enabled }];
  });
  if (entries.length === 0) return;
  try {
    await setUserCommandEnabledOverrides(entries);
  } catch (error) {
    for (const { result, filePath } of entries) {
      await rm(filePath, { force: true });
      result.status = "failed";
      result.error = errorMessage(error);
    }
  }
}

export function createCommandDataSyncMethods(): IDataSyncCategoryService<CommandDataSyncPayload> {
  return {
    async listSyncItems() {
      const [commands, overrides] = await Promise.all([
        resolveUserCommands(),
        readCommandEnabledOverridesFromUserConfig(),
      ]);
      const items: DataSyncListItem[] = [...commands.values()].map((command) => ({
        key: command.key,
        name: command.name,
        ...(command.description ? { description: command.description } : {}),
        signature: { fileCount: 1, totalBytes: command.content.byteLength },
        // A single file, whose bytes were already read at list time; return the hash directly.
        contentHash: hashContent(command.content),
        enabled: overrides.get(command.filePath) ?? true,
        // As the target: a command with the same key located in a compatible directory or being a symlink is not overwritten. It affects only that item and does not disable the whole category.
        ...(command.source === "agents"
          ? { overwriteBlockedReason: "compat-directory" as const }
          : command.isSymlink
            ? { overwriteBlockedReason: "target-symlink" as const }
            : {}),
      }));
      return { items, homeDir: resolveUserHomeDir() };
    },

    async getSyncContentHashes(params) {
      const commands = await resolveUserCommands();
      const hashes: Record<string, string> = {};
      for (const key of params.keys) {
        const command = commands.get(key);
        if (command) hashes[key] = hashContent(command.content);
      }
      return { hashes };
    },

    async checkSyncWriteAccess() {
      return await checkRemoteSyncDirectoriesWriteAccess([
        commandsRoot("forge"),
        join(resolveUserHomeDir(), ".spark", "cli"),
      ]);
    },

    async exportSyncItems(params) {
      const [commands, overrides] = await Promise.all([
        resolveUserCommands(),
        readCommandEnabledOverridesFromUserConfig(),
      ]);
      return {
        sourceHomeDir: resolveUserHomeDir(),
        items: params.keys.map((key) => {
          const command = commands.get(key);
          if (!command) throw new Error(`command sync item not found: ${key}`);
          return {
            key,
            name: command.name,
            relativePath: command.relativePath,
            content: new Uint8Array(command.content),
            enabled: overrides.get(command.filePath) ?? true,
          };
        }),
      };
    },

    async importSyncItems(params) {
      const current = await resolveUserCommands();
      const payloadByKey = new Map(params.payload.items.map((item) => [item.key, item]));
      const results: ImportResult[] = [];
      for (const item of params.items) {
        results.push(await importOne(item, payloadByKey.get(item.key), current));
      }
      await applyCreatedEnabledState(results, payloadByKey);
      return { results: results.map(({ createdPath: _createdPath, ...result }) => result) };
    },
  };
}
