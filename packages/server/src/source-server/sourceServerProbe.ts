import {
  normalizeRemoteArch,
  normalizeRemotePlatform,
  resolveRemotePlatform,
} from "@spark/server/remote/detectEnv.js";
import type { IRemoteBackend } from "@spark/server/remote/backend.js";
import {
  assertSupportedRemoteEnvironment,
  createUnsupportedRemotePlatformError,
  WINDOWS_NATIVE_REMOTE_UNSUPPORTED_MESSAGE,
} from "@spark/server/remote/remotePlatformSupport.js";
import {
  collectCommand,
  readLastJsonLine,
  readUniqueVersion,
  throwIfAborted,
} from "@spark/server/source-server/sourceServerTransportRuntime.js";
import type {
  SourceServerProbeOptions,
  SourceServerProbeResult,
  TransportContext,
} from "@spark/server/source-server/transportAdapter.js";

const SERVER_ROOT_SHELL = '"$HOME/.spark/server"';
const SERVER_BIN_SHELL = '"$HOME/.spark/server/bin/zcode"';
const SERVER_CURRENT_SHELL = `${SERVER_ROOT_SHELL}/current.json`;
const SERVER_STATUS_SHELL = `${SERVER_ROOT_SHELL}/run/status.json`;
const SERVER_DOWNGRADE_SHELL = `${SERVER_ROOT_SHELL}/downgrade.json`;
const SOURCE_SERVER_PROBE_MARKER_PREFIX = "__ZCODE_PROBE_";

function buildSourceServerProbeCommand(includeReleaseIdentity: boolean): string {
  return [
    "set +e",
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}PLATFORM__\\n'`,
    // Bug cause: set +e plus a trailing printf masked a uname failure as exit 0, and empty fields were then misreported as an unsupported system.
    // system and architecture are required results; only failures of those two commands abort the probe, optional metadata may still be missing.
    "uname -s || exit $?",
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}ARCH__\\n'`,
    "uname -m || exit $?",
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}ROOT__\\n'`,
    `printf '%s\\n' ${SERVER_ROOT_SHELL}`,
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}KERNEL__\\n'`,
    "if [ -r /proc/sys/kernel/ostype ]; then cat /proc/sys/kernel/ostype; else printf '\\n'; fi",
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}LIBC__\\n'`,
    // the bundled Node needs glibc 2.28. musl has no GNU_LIBC_VERSION, so only its dynamic linker tells; check glibc first,
    // because glibc systems like Debian also have /lib/ld-musl-*.so.1 once the musl package is installed. macOS shows neither.
    "if libc_version=$(getconf GNU_LIBC_VERSION 2>/dev/null); then printf '%s\\n' \"$libc_version\"; else for musl_loader in /lib/ld-musl-*.so.1; do if [ -e \"$musl_loader\" ]; then printf 'musl\\n'; break; fi; done; fi",
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}INSTALLED__\\n'`,
    `if [ -f ${SERVER_BIN_SHELL} ]; then printf '1\\n'; else printf '0\\n'; fi`,
    ...(includeReleaseIdentity
      ? [
          `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}RELEASE__\\n'`,
          `if [ -r ${SERVER_CURRENT_SHELL} ]; then cat ${SERVER_CURRENT_SHELL}; fi`,
        ]
      : []),
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}RELEASEID__\\n'`,
    `if [ -r ${SERVER_CURRENT_SHELL} ]; then sed -n 's/^[[:space:]]*"releaseId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${SERVER_CURRENT_SHELL} | head -n 1; fi`,
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}DOWNGRADE__\\n'`,
    `if [ -r ${SERVER_DOWNGRADE_SHELL} ]; then tr -d '\\r\\n' < ${SERVER_DOWNGRADE_SHELL}; printf '\\n'; fi`,
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}VERSION__\\n'`,
    `if [ -r ${SERVER_CURRENT_SHELL} ]; then sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${SERVER_CURRENT_SHELL} | head -n 1; fi`,
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}STATUS__\\n'`,
    // Bug cause: each probe launched two full Server CLIs, and on a cold cache even version/status reads exhausted the
    // 10-second startup budget. current/status are the CLI's own authoritative persisted files; status is reused only while its PID is still alive.
    `if [ -r ${SERVER_STATUS_SHELL} ]; then status_pid=$(sed -n 's/^[[:space:]]*"pid"[[:space:]]*:[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p' ${SERVER_STATUS_SHELL} | head -n 1); if [ -n "$status_pid" ] && kill -0 "$status_pid" 2>/dev/null; then tr -d '\\r\\n' < ${SERVER_STATUS_SHELL}; printf '\\n'; fi; fi`,
    `printf '${SOURCE_SERVER_PROBE_MARKER_PREFIX}END__\\n'`,
  ].join("; ");
}

function readSourceServerProbeSections(output: string): Map<string, string> {
  const parts = output.split(/__ZCODE_PROBE_([A-Z]+)__\r?\n/gu);
  const sections = new Map<string, string>();
  for (let index = 1; index + 1 < parts.length; index += 2) {
    sections.set(parts[index]!, parts[index + 1]!.trim());
  }
  return sections;
}

/** A failure of the remote environment check itself; only that counts as a preflight failure - transport failures to connect or run commands are not absorbed by the probe stage. */
export class SourceServerProbeEnvironmentError extends Error {
  public override readonly name = "SourceServerProbeEnvironmentError";
}

// the English signature of cmd.exe / PowerShell not finding `/bin/sh`. A uname failure also exits non-zero,
// so judge "unsupported" only from the explicit Windows shell error; do not lump every probe failure into this class.
// Bug cause: the old logic also treated U+FFFD (non-UTF-8 bytes) as a GBK Windows error. Mojibake only means lossy decoding:
// a POSIX login shell's startup script can print a local-encoding error and exit before the probe runs, and wsl.exe's Chinese prompt under WSL is
// UTF-16LE; both were reported as "Windows native remote hosts not supported". On mojibake alone, keep the preflight failure with the raw stderr.
const WINDOWS_NATIVE_SHELL_FAILURE_PATTERN =
  /CommandNotFoundException|FullyQualifiedErrorId|is not recognized as (?:an internal or external command|the name of a cmdlet)|The system cannot find the path specified/iu;

// the dynamic-linking floor of the archive's bundled official Node (SERVER_RUNTIME_NODE_VERSION) Linux build, kept in sync with Node major versions.
const SOURCE_SERVER_MIN_GLIBC_VERSION = [2, 28] as const;

function warnUnsupportedLibc(platform: string, libcText: string, context: TransportContext): void {
  if (platform !== "linux") return;
  // the old implementation treated the system glibc report as grounds to refuse connecting, so even an existing service could not be attempted.
  // keep the compatibility-risk hint for the bundled runtime; whether it actually runs is decided by the later install/start; unknown versions are not guessed.
  let detected: string;
  const match = /^glibc\s+(\d+)\.(\d+)/iu.exec(libcText);
  if (match) {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const [minMajor, minMinor] = SOURCE_SERVER_MIN_GLIBC_VERSION;
    if (major > minMajor || (major === minMajor && minor >= minMinor)) return;
    detected = `Remote glibc ${major}.${minor} is older than`;
  } else if (libcText === "musl") {
    // under musl the bundled Node measurably cannot run (still reports fcntl64: symbol not found with gcompat installed); likewise only a hint.
    detected = "Remote uses musl libc instead of";
  } else {
    return;
  }
  const required = SOURCE_SERVER_MIN_GLIBC_VERSION.join(".");
  context.onLog?.({
    phase: "probe",
    level: "warn",
    message:
      `${detected} glibc ${required} required by the bundled Spark Source Server runtime. Spark Source Server may fail to start. ` +
      "Continuing installation or connection.",
  });
}

function isWindowsNativeShellFailure(stderr: string): boolean {
  return WINDOWS_NATIVE_SHELL_FAILURE_PATTERN.test(stderr);
}

/** the downgrade marker belongs to the release that wrote it; once current points at another release the marker is void. */
function readDowngradedFrom(markerText: string, currentReleaseId: string): string | undefined {
  if (!markerText || !currentReleaseId) return undefined;
  try {
    const marker = JSON.parse(markerText) as { releaseId?: unknown; fromVersion?: unknown };
    return marker.releaseId === currentReleaseId &&
      typeof marker.fromVersion === "string" &&
      marker.fromVersion.trim()
      ? marker.fromVersion.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export async function probeSourceServer(
  backend: IRemoteBackend,
  context: TransportContext,
  options: SourceServerProbeOptions,
): Promise<SourceServerProbeResult> {
  throwIfAborted(context.signal);
  // Bug cause: cold starts used to create several SSH channels, serially or concurrently, to read environment, install, release, version, status;
  // serial blew the 10-second budget, and concurrent triggered Bad packet length during the first handshake. One read-only POSIX channel
  // serving all three Backends both keeps the Adapter contract and collapses the probe to a single remote round-trip.
  const result = await collectCommand(
    await backend.exec(buildSourceServerProbeCommand(options.includeReleaseIdentity === true)),
  );
  if (result.exitCode !== 0) {
    // Bug cause: Docker's `docker exec` also exits 1 when the daemon is unavailable, indistinguishable from a remote script failure,
    // so docker CLI errors were reported as remote environment check failures; without socket permission the cause text even read "no container write permission".
    // let the backend confirm the transport itself works first; when it does not, throw its transport error instead of a preflight failure.
    await backend.diagnoseExecFailure?.();
    // Bug cause: Windows OpenSSH's default shell is cmd/PowerShell, so the fixed `/bin/sh` cannot start;
    // the old logic only reported "remote environment check failed" and showed GBK mojibake as the reason, so users could not tell Windows native hosts are unsupported.
    if (isWindowsNativeShellFailure(result.stderr)) {
      throw Object.assign(
        createUnsupportedRemotePlatformError(WINDOWS_NATIVE_REMOTE_UNSUPPORTED_MESSAGE),
        { cause: new Error(result.stderr.trim()) },
      );
    }
    throw new SourceServerProbeEnvironmentError(
      result.stderr.trim() || "Source Server environment probe failed",
    );
  }
  const sections = readSourceServerProbeSections(result.stdout);
  // Bug cause (ZCT-2114700808714715136): exit 0 does not guarantee the script ran to completion; missing fields defaulted to empty,
  // which both misreported the system as unsupported and read a missing INSTALLED as not-installed, overwriting an existing Source's install state.
  // reject incomplete results at the single probe boundary, so upper layers never pick packages or mutate install state from unknown values.
  const invalidFields = ["PLATFORM", "ARCH", "ROOT"].filter((field) => !sections.get(field));
  if (!["0", "1"].includes(sections.get("INSTALLED") ?? "")) invalidFields.push("INSTALLED");
  if (!sections.has("END")) invalidFields.push("END");
  if (invalidFields.length) {
    const stderr = result.stderr.trim().slice(0, 2_048);
    throw new SourceServerProbeEnvironmentError(
      `Source Server environment probe returned incomplete or invalid output: ${invalidFields.join(", ")}` +
        (stderr ? `; ${stderr}` : ""),
    );
  }
  const reportedPlatform = sections.get("PLATFORM") ?? "";
  const kernelOstype = sections.get("KERNEL") ?? "";
  const environment = {
    platform: resolveRemotePlatform(normalizeRemotePlatform(reportedPlatform), kernelOstype),
    arch: normalizeRemoteArch(sections.get("ARCH") ?? ""),
    ...(sections.get("ROOT") ? { installPath: sections.get("ROOT") } : {}),
  };
  // unsupported platforms carry the public code remote-platform-unsupported and are thrown as-is, not wrapped in a generic preflight failure.
  assertSupportedRemoteEnvironment(environment);
  warnUnsupportedLibc(environment.platform, sections.get("LIBC") ?? "", context);
  const installed = sections.get("INSTALLED") === "1";
  if (!installed) return { ...environment, installed: false };

  let installedArchiveSha256: string | undefined;
  const releaseText = sections.get("RELEASE");
  if (releaseText) {
    try {
      const current = JSON.parse(releaseText) as { archiveSha256?: unknown };
      if (
        typeof current.archiveSha256 === "string" &&
        /^[a-f0-9]{64}$/iu.test(current.archiveSha256)
      ) {
        installedArchiveSha256 = current.archiveSha256.toLowerCase();
      }
    } catch (error) {
      // Bug cause: an old dev install of the same version may have no archive identity; the miss must be projected as unknown,
      // letting the dev-mode content-addressing policy trigger a refresh, and the old Server's metadata format must not block the probe.
      context.onLog?.({
        phase: "probe",
        message: `Source Server release identity is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  const versionText = sections.get("VERSION") ?? "";
  const statusText = sections.get("STATUS") ?? "";
  let installedVersion: string | undefined;
  let daemonStatus: SourceServerProbeResult["daemonStatus"];
  try {
    if (versionText) installedVersion = readUniqueVersion(versionText);
  } catch {
    installedVersion = undefined;
  }
  try {
    if (statusText) daemonStatus = readLastJsonLine(statusText) as typeof daemonStatus;
  } catch {
    daemonStatus = undefined;
  }
  const downgradedFrom = readDowngradedFrom(
    sections.get("DOWNGRADE") ?? "",
    sections.get("RELEASEID") ?? "",
  );
  return {
    ...environment,
    installed: true,
    ...(installedArchiveSha256 ? { installedArchiveSha256 } : {}),
    ...(installedVersion ? { installedVersion } : {}),
    ...(downgradedFrom ? { downgradedFrom } : {}),
    ...(daemonStatus ? { daemonStatus } : {}),
  };
}
