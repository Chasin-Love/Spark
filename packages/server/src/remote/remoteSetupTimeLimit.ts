import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Reads remoteSetupTimeLimitMinutes from ~/.spark/v2/setting.json. Missing, broken or 0 means off. Never throws. */
export function readSetupTimeLimitSetting(homeDir: string = homedir()): number | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(homeDir, ".spark", "v2", "setting.json"), "utf8"));
    const value = (parsed as { remoteSetupTimeLimitMinutes?: unknown } | null)?.remoteSetupTimeLimitMinutes;
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Optional time limit for the first remote setup. OFF by default.
 * Turn it on with SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES=<minutes> (a whole number above 0).
 * When on and the time runs out, the setup is cancelled with a plain message. Never on unless asked for.
 */
export function resolveSetupTimeLimitMs(
  env: Record<string, string | undefined>,
  settingMinutes: number | null = null,
): number | null {
  const raw = env["SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES"]?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    // No environment value: use the Settings value (0 or missing means off).
    return settingMinutes !== null && settingMinutes > 0 ? settingMinutes * 60_000 : null;
  }
  const minutes = Number(raw);
  return minutes > 0 ? minutes * 60_000 : null;
}

export function withSetupTimeLimit(
  signal: AbortSignal | undefined,
  env: Record<string, string | undefined>,
  settingMinutes: number | null = null,
): { signal: AbortSignal | undefined; clear: () => void } {
  const limitMs = resolveSetupTimeLimitMs(env, settingMinutes);
  if (limitMs === null) return { signal, clear: () => {} };
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(
      new Error(
        `Remote setup stopped: your optional time limit of ${Math.round(limitMs / 60_000)} minute(s) ran out.`,
      ),
    );
  }, limitMs);
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
    },
  };
}
