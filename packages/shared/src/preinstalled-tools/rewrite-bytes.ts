import type { PreinstalledToolManifest } from "@spark/shared/preinstalled-tools";

type RewriteRule = NonNullable<PreinstalledToolManifest["rewrite"]>[number];

export class PreinstalledToolRewriteError extends Error {
  constructor(
    public readonly code: "unsupported" | "extract",
    message: string,
    public readonly placeholderBytes: number,
    public readonly installationBytes: number,
  ) {
    super(message);
    this.name = "PreinstalledToolRewriteError";
  }
}

function replaceBytes(input: Buffer, placeholder: Buffer, replacement: Buffer): Buffer {
  const parts: Buffer[] = [];
  let cursor = 0;
  for (let at = input.indexOf(placeholder); at !== -1; at = input.indexOf(placeholder, cursor)) {
    parts.push(input.subarray(cursor, at), replacement);
    cursor = at + placeholder.length;
  }
  if (cursor === 0) return input;
  parts.push(input.subarray(cursor));
  return Buffer.concat(parts);
}

function replaceBinaryPrefixes(input: Buffer, placeholder: Buffer, replacement: Buffer): Buffer {
  const parts: Buffer[] = [];
  let cursor = 0;
  for (let at = input.indexOf(placeholder); at !== -1; at = input.indexOf(placeholder, cursor)) {
    const terminator = input.indexOf(0, at);
    const end = terminator === -1 ? input.length : terminator + 1;
    const original = input.subarray(at, end);
    const rewritten = replaceBytes(original, placeholder, replacement);
    // The NUL must be padded at the end of the whole string; padding it after the prefix would truncate path suffixes such as /share.
    parts.push(
      input.subarray(cursor, at),
      rewritten,
      Buffer.alloc(original.length - rewritten.length),
    );
    cursor = end;
  }
  if (cursor === 0) return input;
  parts.push(input.subarray(cursor));
  return Buffer.concat(parts);
}

/** The pure byte format boundary shared by building and installing; it reads no files and publishes no state. */
export function rewritePreinstalledToolBytes(
  input: Buffer,
  rule: RewriteRule,
  installationDir: string,
): Buffer {
  const placeholder = Buffer.from(rule.placeholder, "utf8");
  const replacement = Buffer.from(installationDir, "utf8");
  if (!placeholder.length)
    throw new PreinstalledToolRewriteError(
      "extract",
      "Empty relocation placeholder",
      0,
      replacement.length,
    );
  if (rule.mode !== "text" && replacement.length > placeholder.length)
    throw new PreinstalledToolRewriteError(
      "unsupported",
      "Installation path exceeds relocation placeholder",
      placeholder.length,
      replacement.length,
    );
  if (rule.mode === "text") return replaceBytes(input, placeholder, replacement);
  if (rule.mode === "binary") return replaceBinaryPrefixes(input, placeholder, replacement);
  for (
    let at = input.indexOf(placeholder);
    at !== -1;
    at = input.indexOf(placeholder, at + placeholder.length)
  ) {
    const next = input[at + placeholder.length];
    if (next !== undefined && next !== 0 && next !== 0x2f)
      throw new PreinstalledToolRewriteError(
        "extract",
        "Invalid directory prefix boundary",
        placeholder.length,
        replacement.length,
      );
  }
  // C++ can compile the original path length into a constant; the directory slot is filled with separators, so an appended subdirectory does not land after the NUL.
  const padded = Buffer.alloc(placeholder.length, 0x2f);
  replacement.copy(padded);
  return replaceBytes(input, placeholder, padded);
}
