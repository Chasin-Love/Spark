function redactUnquotedPath(value: string): string {
  // A bare path may contain spaces, so a username/directory after a space must not be let through as body text. Only machine-recognizable
  // diagnostic tails and already redacted fields are kept; other tails that cannot be disambiguated continue to be filtered conservatively, and producers should quote paths.
  // Cause of the bug: a Docker error also prints a bare socket path after the URL, and the old rule swallowed it along with the trailing connect
  // system error; only these three diagnostics with explicit delimiters are let through, and path boundaries are still not guessed by spaces.
  // Cause of the bug (ZCT-2115996335380615168): when glibc is too old the dynamic linker prints
  // `<program>: <library>: version `GLIBC_2.28' not found (required by <program>)`, and the bare path matched all the way to `'`,
  // so the missing symbol was masked together with the path, and the user saw only `[redacted-path]' not found`. `: version `<symbol>`` is let through,
  // and the symbol contains only word characters and dots, so it does not bring out a path fragment.
  const suffix =
    value.match(
      /(?:: connect: (?:no such file or directory|connection refused|permission denied)|: version `[\w.]+|(?:\s+(?:failed with exit code -?\d+|permission denied|no space left on device|read-only file system|[\w-]+=\[redacted\]))+)\.?$/iu,
    )?.[0] ?? "";
  return `[redacted-path]${suffix}`;
}

/**
 * Cause of the bug: known secrets were once replaced by substring, so a short password (such as `dev`) would change the fixed text `device` into
 * `[redacted]ice`, and reading the log would let one infer the password. A secret must be matched as a whole token: when the secret's first/last character is
 * an ASCII word character, the adjacent character must not also be an ASCII word character; non-ASCII characters such as Chinese still count as boundaries.
 */
function secretTokenPattern(secret: string): RegExp {
  const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = /^\w/.test(secret) ? "(?<!\\w)" : "";
  const after = /\w$/.test(secret) ? "(?!\\w)" : "";
  return new RegExp(`${before}${escaped}${after}`, "g");
}

/** The filter boundary shared by all user-visible connection logs (including feedback attachments); raw diagnostics are written to disk separately. */
export function sanitizeRemoteConnectionLog(
  message: string,
  secrets: readonly string[] = [],
): string {
  let result = message;
  for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) {
    result = result.replace(secretTokenPattern(secret), "[redacted]");
  }
  return (
    result
      .replace(/-----BEGIN [\s\S]*?-----END [^-]+-----/g, "[redacted]")
      // Basic/Cookie values in a Header may contain spaces and semicolons, and truncating at a single token would leak the remaining credentials.
      // Only quoted keys are treated as structured fields; an ordinary Header is always masked to the end of the line, including content after a quoted value.
      .replace(
        /(["'](?:authorization|(?:set-)?cookie)["'][ \t]*[:=][ \t]*)(?:\[redacted\](?=[,}\]\r\n]|$)|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\r\n]*)/gi,
        "$1[redacted]",
      )
      .replace(/(\b(?:authorization|(?:set-)?cookie)[ \t]*[:=][ \t]*)[^\r\n]*/gi, "$1[redacted]")
      .replace(/\b(Bearer|Basic)[ \t]+[^\s,"'};]+/gi, "$1 [redacted]")
      .replace(
        /(["']?(?:[\w-]*token|[\w-]*api[_-]?key|[\w-]*secret|password|passphrase|privateKey|credentialRef|credentialId|profileId|sourceServerId|serverId|deviceId)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi,
        "$1[redacted]",
      )
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
      // Cause of the bug: docker CLI errors carry the daemon address (unix:// / npipe:// / tcp://), the old rule did not recognize these protocols,
      // and the `x:/` inside `unix:` was taken by the Windows drive letter rule below as a path start, masking all the way to the end of the line,
      // so the user could not see reasons such as "Is the docker daemon running?". They are now masked as whole URLs, keeping the following body text.
      .replace(/(?:https?|wss?|file|unix|npipe|tcp):\/\/[^\s"'<>]+/gi, "[redacted-url]")
      // Quotes provide an exact boundary, keeping the following body text; without quotes the end of a path cannot be guessed by spaces.
      .replace(/"(?:~?\/|[A-Za-z]:[\\/]|\\\\)(?:\\[^\r\n]|[^"\\\r\n])*"/g, "[redacted-path]")
      .replace(/'(?:~?\/|[A-Za-z]:[\\/]|\\\\)[^'\r\n]*'/g, "[redacted-path]")
      .replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n"'<>]+/g, redactUnquotedPath)
      .replace(
        /(^|[\s("'=:[])(~?\/[^\r\n"'<>),;]+)/g,
        (_match, prefix: string, path: string) => `${prefix}${redactUnquotedPath(path)}`,
      )
      // oxlint-disable-next-line no-control-regex -- strips terminal ANSI control sequences, so user logs keep only readable text.
      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
      .trim()
  );
}

/**
 * The transfer key of upload/download progress (transfer type + resource identifier); returns null when the message is not progress. Only the latest line is kept per key:
 * the Host operation log merges by it when writing, and the wizard's live connection log also merges by it. A message may carry the `[source-server:<phase>]` prefix.
 */
export function getRemoteTransferProgressKey(message: string): string | null {
  const progressMessage = message.replace(/^\[source-server:[^\]]+\]\s*/u, "");
  const downloadMatch = /^download progress:\s*(?:\[([^\]]+)\])?/iu.exec(progressMessage);
  if (downloadMatch) return `download:${downloadMatch[1]?.trim() ?? ""}`;
  const uploadMatch = /^upload progress(?: \[([^\]]+)\])?(?: \((.+)\))?:/iu.exec(progressMessage);
  if (!uploadMatch) return null;
  return `upload:${uploadMatch[1]?.trim() ?? ""}:${uploadMatch[2]?.trim() ?? ""}`;
}

export function remoteConnectionFailureLogLevel(code: string): "info" | "error" {
  // A connection rejected during an update is a wait point, not a connection failure; like waiting for install confirmation it is recorded as info.
  return code === "source-server-install-required" ||
    code === "source-server-update-in-progress" ||
    code === "remote-connection-canceled" ||
    code === "remote-bind-canceled"
    ? "info"
    : "error";
}
