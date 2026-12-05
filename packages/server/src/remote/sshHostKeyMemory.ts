import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Remember an SSH server the first time it is seen. If its fingerprint ever changes, warn loudly.
 * Warn only. This never blocks a connection. Only the fingerprint is stored, never keys or passwords.
 */
export type HostKeyCheck = "first-seen" | "match" | "changed";

export function defaultKnownHostsPath(): string {
  return join(process.env["SPARK_DATA_BASE_DIR"] || homedir(), ".spark", "v2", "ssh-known-hosts.json");
}

function readStore(file: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    }
  } catch {
    // missing or unreadable file means nothing is remembered yet
  }
  return {};
}

export function checkAndRememberHostKey(params: {
  file: string;
  host: string;
  port: number;
  fingerprint: string;
}): HostKeyCheck {
  const key = `${params.host.toLowerCase()}:${params.port}`;
  const store = readStore(params.file);
  const known = store[key];
  if (known === undefined) {
    try {
      mkdirSync(dirname(params.file), { recursive: true });
      writeFileSync(params.file, JSON.stringify({ ...store, [key]: params.fingerprint }, null, 2));
    } catch {
      // cannot save: still connect, just cannot remember
    }
    return "first-seen";
  }
  // The remembered fingerprint is kept when it changes, so the warning repeats until it is removed by hand.
  return known === params.fingerprint ? "match" : "changed";
}

export function createHostKeyVerifier(params: {
  host: string;
  port: number;
  file?: string;
  warn?: (message: string) => void;
}): (fingerprint: string) => boolean {
  const warn = params.warn ?? ((m: string) => console.warn(m));
  return (fingerprint: string) => {
    const result = checkAndRememberHostKey({
      file: params.file ?? defaultKnownHostsPath(),
      host: params.host,
      port: params.port,
      fingerprint,
    });
    if (result === "changed") {
      warn(
        `WARNING: the identity of SSH server ${params.host}:${params.port} has CHANGED since you first connected. ` +
          "Someone may be pretending to be your server, or the server was reinstalled. Connecting anyway (nothing is blocked). " +
          `New fingerprint (sha256, hex): ${fingerprint}`,
      );
    } else if (result === "first-seen") {
      warn(`Remembered SSH server ${params.host}:${params.port} (first connection). You will be warned if it changes.`);
    }
    return true;
  };
}
