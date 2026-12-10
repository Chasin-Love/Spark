import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import {
  createConfig,
  resolveWorkspaceHookTrustIdentityForWorkspace,
  type ConfigResult,
} from "@spark/adapters/config";
import { inspectWorkspacePluginRoot, workspacePluginRootKey } from "@spark/adapters/plugins";
import { resolveWorkspaceHookTrustStorePath } from "@spark/adapters/storage";
import type { Logger, WorkspacePluginDiscovery } from "@spark/contracts";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import type {
  WorkspacePluginTrustReasonCode,
  WorkspacePluginTrustTarget,
} from "./contract.js";

export type { WorkspacePluginTrustContract, WorkspacePluginTrustReasonCode } from "./contract.js";

// ============================================================
// Project-directory plugin trust (docs/plugins/workspace-plugin-dir-trust.md).
// The `plugins.dirs` of project `.spark/config.json` only produces candidates; only after the user trusts them one by one on the settings page,
// with records written into the user-domain store, does plugin discovery enable them. The record key is Trust identity (same
// resolver as Hook trust: remote uses workspaceIdentity, a managed worktree normalizes to the source repo) + plugin-root relative path +
// declaration digest. Repository files cannot write or forge records here.
// ============================================================

const STORE_NAME = "workspace-plugin-trust-v1.json";
const DIGEST_PATTERN = /^[a-f0-9]{64}$/u;

const recordSchema = z
  .object({
    workspaceIdentity: z.string().min(1),
    pluginRoot: z.string().min(1),
    declarationDigest: z.string().regex(DIGEST_PATTERN),
    grantedAt: z.string().datetime(),
  })
  .strict();
const storeSchema = z
  .object({ schemaVersion: z.literal(1), records: z.array(recordSchema) })
  .strict();
type TrustRecord = z.infer<typeof recordSchema>;

type WorkspaceTarget = WorkspacePluginTrustTarget;

/** Same directory as the Hook trust store; project config cannot rewrite the user store root. */
async function resolveStorePath(userConfigPath: string | undefined): Promise<string> {
  return join(
    dirname(await resolveWorkspaceHookTrustStorePath({ userConfigPath })),
    STORE_NAME,
  );
}

/** For enable-consent and other same-domain modules to reuse: the trust identity of the same workspace (same resolver as Hook trust). */
export function resolveWorkspacePluginTrustIdentity(target: WorkspaceTarget): Promise<string> {
  return resolveTrustIdentity(target);
}

function resolveTrustIdentity(target: WorkspaceTarget): Promise<string> {
  return resolveWorkspaceHookTrustIdentityForWorkspace({
    workspacePath: resolve(target.workingDirectory),
    ...(target.workspaceIdentity?.trim()
      ? { workspaceIdentity: target.workspaceIdentity.trim() }
      : {}),
    ...(target.env ? { env: target.env } : {}),
  });
}

async function readRecords(path: string): Promise<TrustRecord[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return storeSchema.parse(JSON.parse(text)).records;
}

/**
 * Prepare project-directory candidates and this workspace trust records for plugin discovery. undefined when there are no candidates.
 * When the store cannot be read or is corrupt, treated as no trust: candidates still display as pending-trust, but none is enabled.
 */
export async function resolveWorkspacePluginDiscovery(
  input: WorkspaceTarget & { configResult: ConfigResult; logger?: Logger },
): Promise<WorkspacePluginDiscovery | undefined> {
  const roots = input.configResult.sources.plugins.dirs.workspace;
  if (roots.length === 0) return undefined;
  let trusted: WorkspacePluginDiscovery["trusted"] = [];
  try {
    const identity = await resolveTrustIdentity(input);
    const records = await readRecords(
      await resolveStorePath(input.configResult.sources.user.path),
    );
    trusted = records
      .filter((record) => record.workspaceIdentity === identity)
      .map(({ pluginRoot, declarationDigest }) => ({ pluginRoot, declarationDigest }));
  } catch (error) {
    input.logger?.warn("Workspace plugin trust store unreadable; project plugins stay pending", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { workspaceRoot: resolve(input.workingDirectory), roots, trusted };
}

/**
 * Write or revoke one trust. On trust, the project config and plugin declaration are re-read inside the file lock; the digest must match what the user saw
 * on the settings page; a declaration changed after review is refused, avoiding approve-A-execute-B. Revocation requires no digest match.
 */
export async function setWorkspacePluginTrust(
  input: WorkspaceTarget & {
    pluginRoot: string;
    declarationDigest: string;
    trusted: boolean;
    userConfigPath?: string;
  },
): Promise<{ accepted: boolean; reasonCode?: WorkspacePluginTrustReasonCode }> {
  const workingDirectory = resolve(input.workingDirectory);
  let identity: string;
  let path: string;
  try {
    identity = await resolveTrustIdentity(input);
    path = await resolveStorePath(input.userConfigPath);
  } catch {
    return { accepted: false, reasonCode: "workspace_plugin_trust_unavailable" };
  }
  return withFileLock(path, async () => {
    if (input.trusted) {
      const config = createConfig({
        workingDirectory,
        ...(input.env ? { env: input.env } : {}),
        ...(input.userConfigPath ? { userConfigPath: input.userConfigPath } : {}),
      });
      const rootPath = config.sources.plugins.dirs.workspace.find(
        (root) => workspacePluginRootKey(workingDirectory, root) === input.pluginRoot,
      );
      const current = rootPath
        ? await inspectWorkspacePluginRoot({ workspaceRoot: workingDirectory, rootPath })
        : undefined;
      if (current?.declarationDigest !== input.declarationDigest)
        return { accepted: false, reasonCode: "workspace_plugin_declaration_changed" as const };
    }
    let records: TrustRecord[];
    try {
      records = await readRecords(path);
    } catch {
      // A corrupt store must not be overwritten down to just this one record; the original file is kept for the user or support to investigate.
      return { accepted: false, reasonCode: "workspace_plugin_trust_unavailable" as const };
    }
    // Only the newest record per plugin root: re-trusting after a declaration update replaces the old digest, and revocation deletes all records of that root.
    const next = records.filter(
      (record) => record.workspaceIdentity !== identity || record.pluginRoot !== input.pluginRoot,
    );
    if (input.trusted)
      next.push({
        workspaceIdentity: identity,
        pluginRoot: input.pluginRoot,
        declarationDigest: input.declarationDigest,
        grantedAt: new Date().toISOString(),
      });
    await atomicWritePrivateTextFile(path, JSON.stringify({ schemaVersion: 1, records: next }));
    return { accepted: true };
  });
}
