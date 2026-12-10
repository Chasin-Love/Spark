import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * The 'local usage evidence' judgment of onboarding eligibility (docs/onboarding-record-spec.md section 4).
 *
 * Defect background (the 2026-10 wrong popup in production): the original implementation checked only tasks-index, and the index is a derived projection of the session syncer
 * -- the syncer backfills historical tasks only after the agent/provider is ready, while the judgment runs when login completes and the main UI
 * mounts, earlier than the backfill. An empty index was taken as a 'new user', and existing users were wrongly shown onboarding (forensics confirmed that at judgment
 * time all historical task rows were still in the WAL and not yet on disk).
 *
 * Evidence sources (any hit means an existing user):
 * 1. The tasks-index projection (including tombstones, so an existing user who cleared the task list does not lose eligibility);
 * 2. The agent session database -- only the **deterministically mirrorable** location result is checked (review round 3 CR-01: do not copy the CLI
 *    resolution rules, and skip as 'unknown' when it cannot be determined):
 *    - env SPARK_SESSION_DB_PATH / SPARK_SESSION_DB (when both aliases coexist take the latter by env key order,
 *      consistent with the assignment order of the CLI env adapter);
 *    - storage.sessionDbPath of ~/.spark/cli/config.json (the CLI createConfig default
 *      location is in home, and does not move with the App dataBaseDir);
 *    - default ~/.spark/cli/db/db.sqlite (homedir expanded).
 *    When the value is a relative path, skip this evidence source as unknown (the CLI resolves by each workspace cwd, and the host cannot mirror it);
 *    a project-level config override is likewise treated as unknown (a known limitation, spec section 4).
 *    A read-only query that the session table has at least one row.
 * 3. The old task snapshot directory (v2/sessions, including .deleted.json).
 *
 * Forbidden alternative criteria (lessons of two review rounds): the existence of the tasks-index file, the existence of the session database file (an empty / just-created
 * database does not mean there are sessions), the cli/sessions directory (that is workflow file output). 'Cannot read' (non-ENOENT)
 * is always thrown upward for the UI to conservatively decide not to show -- cannot read != none.
 */

const DEFAULT_SESSION_DB_PATH = "~/.spark/cli/db/db.sqlite";

/** The directory is non-empty. Only ENOENT counts as 'no evidence'; other exceptions are thrown upward, for the UI side to conservatively decide not to show. */
async function hasDirEntry(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw cause;
  }
}

/**
 * On the CLI side `~/` is expanded to homedir by resolvePath, which the host can mirror; an absolute path is usable as is.
 * The resolution base of a relative path is the agent process's workspace cwd (different per workspace), which the host cannot mirror.
 */
function resolveMirroredSessionDbPath(path: string, home: string): string | null {
  if (path.startsWith("~/")) return join(home, path.slice(2));
  if (isAbsolute(path)) return path;
  return null;
}

/** For the dual env aliases take the last occurring value by env key order (consistent with the CLI env adapter's override order). */
function pickEnvSessionDbPath(env: NodeJS.ProcessEnv): string | undefined {
  let picked: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if ((key === "SPARK_SESSION_DB_PATH" || key === "SPARK_SESSION_DB") && value !== undefined) {
      picked = value;
    }
  }
  return picked?.trim() || undefined;
}

export interface ResolveAgentSessionDbPathOptions {
  /** Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Defaults to os.homedir(). */
  homedirPath?: string;
  /** Defaults to ~/.spark/cli/config.json (the default user config location of CLI createConfig). */
  userConfigPath?: string;
  readConfigFile?: (path: string) => Promise<string>;
}

/**
 * Resolve the agent session database path. Returning null means 'cannot be determined' (a relative path or a project-level override) --
 * the caller skips the session evidence source instead of guessing the default path (review round 3 CR-01: a relative path resolves by the agent
 * workspace cwd and project config layers per workspace, neither of which the host can mirror). A config read/
 * parse failure (non-ENOENT) is still thrown upward: cannot read != none.
 */
export async function resolveAgentSessionDbPath(
  options: ResolveAgentSessionDbPathOptions = {},
): Promise<string | null> {
  const env = options.env ?? process.env;
  const home = options.homedirPath ?? homedir();
  const readConfigFile = options.readConfigFile ?? ((path) => readFile(path, "utf-8"));

  const fromEnv = pickEnvSessionDbPath(env);
  if (fromEnv) return resolveMirroredSessionDbPath(fromEnv, home);

  // The default user config location of CLI createConfig is in home (~/.spark/cli/config.json),
  // unrelated to the App dataBaseDir (review round 3 CR-01 item 1, verified empirically with forge-protocol-entrypoint).
  const userConfigPath = options.userConfigPath ?? join(home, ".spark", "cli", "config.json");
  let raw: string;
  try {
    raw = await readConfigFile(userConfigPath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      return resolveMirroredSessionDbPath(DEFAULT_SESSION_DB_PATH, home);
    }
    throw cause;
  }
  const parsed = JSON.parse(raw) as { storage?: { sessionDbPath?: string } };
  const configured = parsed.storage?.sessionDbPath?.trim();
  if (configured) {
    const mirrored = resolveMirroredSessionDbPath(configured, home);
    if (mirrored === null) return null;
    return mirrored;
  }
  return resolveMirroredSessionDbPath(DEFAULT_SESSION_DB_PATH, home);
}

/**
 * Read-only check of the Agent session database: the session table exists and has at least one row. A missing database file = sessions never persisted =
 * no evidence (stat keeps the error code, and only ENOENT counts as no evidence -- review CR-02: existsSync would swallow
 * EACCES/ENOTDIR into false); rows in a WAL not yet checkpointed are equally visible to a read-only connection, independent of the backfill
 * timing; other open/query failures are thrown upward, for the UI to conservatively decide not to show. node:sqlite provides only a synchronous API,
 * the same precedent as TaskIndexRepo.
 */
export async function hasAnyAgentSessionRow(dbPath: string): Promise<boolean> {
  try {
    await stat(dbPath);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw cause;
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    // busy_timeout: when concurrent with a running CLI (the WAL holder), wait briefly instead of an immediate BUSY.
    db.exec("PRAGMA busy_timeout = 2000");
    const hasTable = db
      .prepare(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session') AS has",
      )
      .get();
    if (!hasTable?.has) return false;
    return Boolean(db.prepare("SELECT 1 FROM session LIMIT 1").get());
  } finally {
    db.close();
  }
}

export interface CreateHasExistingLocalTaskOptions {
  /** The device-global task index query; the assembly layer must pass includeDeleted: true (a tombstone is also usage evidence). */
  listIndexTasks: () => Promise<unknown[]>;
  /** The agent session database row query (combining resolveAgentSessionDbPath + hasAnyAgentSessionRow); called lazily. */
  hasAgentSessionRow: () => Promise<boolean>;
  /** The old task snapshot directory ({dataBaseDir}/.spark/v2/sessions, including .deleted.json); resolved lazily. */
  resolveLegacyTaskSessionsDir: () => string;
}

export type HasExistingLocalTask = () => Promise<boolean>;

export function createHasExistingLocalTask(
  options: CreateHasExistingLocalTaskOptions,
): HasExistingLocalTask {
  return async () => {
    if ((await options.listIndexTasks()).length > 0) return true;
    if (await options.hasAgentSessionRow()) return true;
    return hasDirEntry(options.resolveLegacyTaskSessionsDir());
  };
}
