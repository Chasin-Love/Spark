import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SparkStdioTapDevState } from "@spark/shared";
import { getAppConfigDir } from "#src/paths.js";
import { isEffectiveDevelopmentNodeEnv } from "#src/runtime-tools/nodeEnv.js";

interface SparkStdioTapStateFile {
  enabled?: boolean;
}

export function isSparkStdioTapDevVisible(): boolean {
  return isEffectiveDevelopmentNodeEnv();
}

export function getSparkStdioTapDevDir(): string {
  return join(getAppConfigDir(), "dev");
}

export function getSparkStdioTapDevLogDir(): string {
  return join(getSparkStdioTapDevDir(), "stdio-traffic");
}

export function getSparkStdioTapDevStatePath(): string {
  return join(getSparkStdioTapDevDir(), "zcode-stdio-tap.json");
}

function readStateFile(path: string): SparkStdioTapStateFile {
  if (!existsSync(path)) {
    return {};
  }

  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as SparkStdioTapStateFile) : {};
  } catch {
    return {};
  }
}

export function readSparkStdioTapDevState(): SparkStdioTapDevState {
  const visible = isSparkStdioTapDevVisible();
  const statePath = getSparkStdioTapDevStatePath();
  const fileState = readStateFile(statePath);
  return {
    enabled: visible && fileState.enabled === true,
    visible,
    logDir: getSparkStdioTapDevLogDir(),
    statePath,
  };
}

export function setSparkStdioTapDevEnabled(enabled: boolean): SparkStdioTapDevState {
  const visible = isSparkStdioTapDevVisible();
  const statePath = getSparkStdioTapDevStatePath();
  mkdirSync(getSparkStdioTapDevDir(), { recursive: true });
  writeFileSync(
    statePath,
    `${JSON.stringify(
      {
        // Dev-mode stdio capture is high-frequency raw protocol frames, and may be written to a side-channel file only through an explicit switch, to avoid entering production logs by mistake.
        enabled: visible && enabled,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  return readSparkStdioTapDevState();
}
