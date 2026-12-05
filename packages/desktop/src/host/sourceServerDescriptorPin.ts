// Decision 45b: the Source Server release descriptor is the root of trust for the server archive hashes.
// The app checks its SHA-256 against a fixed fingerprint it was given (env SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256, or a
// build-time constant). A mismatch means the descriptor is not the one this release was built with, so it is refused.
// With no fingerprint set the app warns once and carries on (private/dev builds). Archive URLs must be https
// (plain http only for this computer).
import { createHash } from "node:crypto";

declare const __SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256__: string | undefined;

let warnedUnpinned = false;

export function descriptorSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function resolveDescriptorPin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const built =
    typeof __SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256__ === "string"
      ? __SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256__
      : undefined;
  const raw = (env["SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256"] ?? built ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/u.test(raw) ? raw : null;
}

export function assertDescriptorMatchesPin(
  text: string,
  pin: string | null = resolveDescriptorPin(),
): void {
  if (!pin) {
    if (!warnedUnpinned) {
      warnedUnpinned = true;
      console.warn(
        "warning: the remote server release description is not pinned to a fixed fingerprint, so it is trusted as downloaded",
      );
    }
    return;
  }
  const got = descriptorSha256(text);
  if (got !== pin) {
    throw new Error(
      `Source Server release description does not match the expected fingerprint (expected ${pin}, got ${got})`,
    );
  }
}

function isThisComputer(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function keepSecureArchiveUrls(urls: string[]): string[] {
  return urls.filter((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" || (url.protocol === "http:" && isThisComputer(url.hostname));
    } catch {
      return false;
    }
  });
}
