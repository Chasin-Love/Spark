import { execFile } from "node:child_process";

/**
 * Linux close-to-resident-tray capability detection (spec: docs/desktop/linux-close-to-tray.md).
 *
 * The capability signal is whether org.kde.StatusNotifierWatcher has an owner on the session DBus:
 * KDE/XFCE provide it natively; GNOME removed the tray by default and needs a user-installed AppIndicator-style extension.
 * Electron's new Tray() on a hostless GNOME succeeds but neither renders nor errors (silent failure),
 * so the residency switch must not rely on tray creation success and must explicitly probe that DBus name.
 */

export interface DesktopCloseToTrayCapability {
  /** Whether close-to-resident-tray is usable */
  supported: boolean;
  /** Whether this is a GNOME-family desktop without a tray; used only for the settings page to append an extension-install hint to the grayed-out copy */
  gnomeLikeWithoutTray: boolean;
}

export type TraySupportCommandExecutor = (
  command: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string }>;

const STATUS_NOTIFIER_WATCHER_NAME = "org.kde.StatusNotifierWatcher";

const defaultExecutor: TraySupportCommandExecutor = (command, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ stdout });
    });
  });

/** Probe tools tried in order: gdbus (GNOME-family standard) -> busctl (systemd-family standard) -> qdbus (QT-family) */
const probeCommands: ReadonlyArray<{ command: string; args: string[] }> = [
  {
    command: "gdbus",
    args: [
      "call",
      "--session",
      "--dest",
      "org.freedesktop.DBus",
      "--object-path",
      "/org/freedesktop/DBus",
      "--method",
      "org.freedesktop.DBus.NameHasOwner",
      STATUS_NOTIFIER_WATCHER_NAME,
    ],
  },
  {
    command: "busctl",
    args: [
      "--user",
      "call",
      "org.freedesktop.DBus",
      "/org/freedesktop/DBus",
      "org.freedesktop.DBus",
      "NameHasOwner",
      "s",
      STATUS_NOTIFIER_WATCHER_NAME,
    ],
  },
  {
    command: "qdbus",
    args: [
      "org.freedesktop.DBus",
      "/org/freedesktop/DBus",
      "org.freedesktop.DBus.NameHasOwner",
      STATUS_NOTIFIER_WATCHER_NAME,
    ],
  },
];

/**
 * Parse the NameHasOwner output of the three tools:
 * gdbus `(true,)` / busctl `b "true"` / qdbus `true`. Returns null when unrecognized.
 */
export function parseStatusNotifierOwnerOutput(stdout: string): boolean | null {
  const text = stdout.trim();
  // busctl's boolean output is unquoted `b true` / `b false` (only string types are quoted);
  // the quoted variant is also accepted - the fallback chain must stay compatible with real tool output (CR-01).
  if (/^\(true,?\)$/.test(text) || /^b\s+"?true"?$/.test(text) || text === "true") {
    return true;
  }
  if (/^\(false,?\)$/.test(text) || /^b\s+"?false"?$/.test(text) || text === "false") {
    return false;
  }
  return null;
}

/** XDG_CURRENT_DESKTOP containing gnome (case-insensitive) counts as a GNOME-family desktop */
export function isGnomeLikeDesktop(env: NodeJS.ProcessEnv): boolean {
  const desktop = env.XDG_CURRENT_DESKTOP ?? env.XDG_SESSION_DESKTOP ?? "";
  return desktop.toLowerCase().split(/[:;]/).includes("gnome");
}

export async function detectDesktopCloseToTrayCapability(options: {
  platform: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execute?: TraySupportCommandExecutor;
  commandTimeoutMs?: number;
}): Promise<DesktopCloseToTrayCapability> {
  const execute = options.execute ?? defaultExecutor;
  const timeoutMs = options.commandTimeoutMs ?? 1500;
  const env = options.env ?? process.env;

  if (options.platform !== "linux") {
    // The Windows tray is always available; macOS does not use a tray (close-window semantics belong to the system Dock model).
    return { supported: true, gnomeLikeWithoutTray: false };
  }

  // Return as soon as any tool gives a definitive result; all failing means "unavailable" (safe default, never lose contact).
  for (const probe of probeCommands) {
    try {
      const { stdout } = await execute(probe.command, probe.args, timeoutMs);
      const hasOwner = parseStatusNotifierOwnerOutput(stdout);
      if (hasOwner !== null) {
        return { supported: hasOwner, gnomeLikeWithoutTray: !hasOwner && isGnomeLikeDesktop(env) };
      }
    } catch {
      // Tool missing / execution failed / timed out: try the next one
    }
  }
  return { supported: false, gnomeLikeWithoutTray: isGnomeLikeDesktop(env) };
}

/**
 * The window-close branch is a synchronous callback and cannot await probing; the main process maintains a synchronous cache with this monitor.
 * Refresh timing: first probe after app ready, and settings-page IPC queries (re-probe when stale).
 */
export function createCloseToTrayCapabilityMonitor(options: {
  platform: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execute?: TraySupportCommandExecutor;
  commandTimeoutMs?: number;
  staleMs?: number;
  now?: () => number;
}) {
  const staleMs = options.staleMs ?? 10_000;
  const now = options.now ?? Date.now;
  let cached: DesktopCloseToTrayCapability | null = null;
  let cachedAt = 0;
  let pending: Promise<DesktopCloseToTrayCapability> | null = null;

  const detect = () =>
    detectDesktopCloseToTrayCapability({
      platform: options.platform,
      env: options.env,
      execute: options.execute,
      commandTimeoutMs: options.commandTimeoutMs,
    });

  return {
    /** Synchronous cache; null until the first probe completes after startup (callers treat it as the safe default "unavailable") */
    getSync(): DesktopCloseToTrayCapability | null {
      return cached;
    },
    refresh(force = false): Promise<DesktopCloseToTrayCapability> {
      if (!force && cached && now() - cachedAt < staleMs) {
        return Promise.resolve(cached);
      }
      pending ??= detect()
        .then((result) => {
          cached = result;
          cachedAt = now();
          return result;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    },
  };
}

export type CloseToTrayCapabilityMonitor = ReturnType<typeof createCloseToTrayCapabilityMonitor>;

/**
 * The final ruling on close-to-hide capability (CR-01): the DBus watcher existing only proves "the desktop may have a tray host";
 * it cannot prove the Electron Tray instance was created successfully (a missing icon, an unready session and so on make new Tray() throw).
 * Before hiding the window, the final user entry must be verified to really exist, or the spec's "never lose contact after hiding" promise is broken.
 * - Windows: tray instance created successfully (no DBus concept)
 * - Linux: tray instance created successfully AND the DBus capability probe passed (creation presupposes the probe passed; the double condition backstops
 *   the extreme case of the watcher going offline mid-way)
 * - Other platforms: cannot hide (darwin follows the system default and never enters this branch)
 */
export function resolveCloseToTraySupported(input: {
  platform: NodeJS.Platform;
  desktopTrayReady: boolean;
  capabilitySupported: boolean | undefined;
}): boolean {
  if (input.platform === "win32") {
    return input.desktopTrayReady;
  }
  if (input.platform === "linux") {
    return input.desktopTrayReady && input.capabilitySupported === true;
  }
  return false;
}

/**
 * Linux default-value reset (spec: the settings-item section).
 * shared's migrateCloseToTrayOnWindowsDefault has no platform concept, and existing Linux users were already reset to true;
 * but Linux previously had no settings entry, so an existing true cannot be an explicit user choice - force-reset to default-off on first launch.
 */
export function resolveCloseToTrayBootstrapValue(input: {
  platform: NodeJS.Platform;
  stored: boolean | undefined;
  linuxMigrationInitialized: boolean | undefined;
}): { value: boolean; needsLinuxMigration: boolean } {
  if (input.platform !== "linux") {
    return { value: input.stored ?? true, needsLinuxMigration: false };
  }
  if (input.linuxMigrationInitialized !== true) {
    return { value: false, needsLinuxMigration: true };
  }
  return { value: input.stored ?? false, needsLinuxMigration: false };
}

/**
 * The runtime-value ruling after a migration persist failure (CR-02): when the persistence layer is unwritable (disk full / read-only etc.),
 * the in-memory value falls back to the persisted file's current value, keeping "the file is the single source of truth" - otherwise main would treat it as false
 * while the settings page reads true from the file, recreating dual data sources. The migration retries on next launch;
 * during the failure, Linux users keep the old behavior (migration-incomplete state), which is acceptable.
 */
export function resolveCloseToTrayRuntimeValue(input: {
  platform: NodeJS.Platform;
  stored: boolean | undefined;
  linuxMigrationInitialized: boolean | undefined;
  migrationPersisted: boolean;
}): boolean {
  const bootstrap = resolveCloseToTrayBootstrapValue(input);
  if (bootstrap.needsLinuxMigration && !input.migrationPersisted) {
    return input.stored ?? true;
  }
  return bootstrap.value;
}
