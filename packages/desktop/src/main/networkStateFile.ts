import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SPARK_ARMS_RUM_ENDPOINT, SPARK_TELEMETRY_REPORT_ENDPOINT, formatNetworkState } from "@spark/shared";

export interface WriteNetworkStateOptions {
  configDir: string;
  env: Record<string, string | undefined> | undefined;
  logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  telemetryEndpointInjected?: boolean;
  now?: Date;
}

/** v135: writes <configDir>/network-state.txt and logs it. Returns the file path, or undefined if the write failed. */
export function writeNetworkStateFile(options: WriteNetworkStateOptions): string | undefined {
  const text = formatNetworkState({
    env: options.env,
    telemetryEndpointInjected:
      options.telemetryEndpointInjected ??
      (SPARK_ARMS_RUM_ENDPOINT !== "" || SPARK_TELEMETRY_REPORT_ENDPOINT !== ""),
    now: options.now,
  });
  options.logger?.info("[network-state]\n" + text);
  try {
    mkdirSync(options.configDir, { recursive: true });
    const file = join(options.configDir, "network-state.txt");
    writeFileSync(file, text, "utf8");
    return file;
  } catch (error) {
    options.logger?.warn("[network-state] could not write network-state.txt:", error);
    return undefined;
  }
}
