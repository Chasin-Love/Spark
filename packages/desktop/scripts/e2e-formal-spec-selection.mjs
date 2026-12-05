// Reading the internal queue directly would make the open-source WDIO config fail to load; the list is generated from the original queue, and the target decision stays consistent.
import remoteTargetSpecs from "./e2e-remote-target-specs.json" with { type: "json" };
import {
  DEDICATED_FIXTURE_SPECS,
  QUEUED_SPECIAL_ENVIRONMENT_SPECS,
} from "./r3-remote-spec-inventory.mjs";

const dedicatedFormalSpecs = [
  ...DEDICATED_FIXTURE_SPECS,
  ...QUEUED_SPECIAL_ENVIRONMENT_SPECS,
  // After promotion the default recursive set would hit special cases: Python lacks real resources, and the Mach-O rewrite lacks macOS and a HOME with non-ASCII characters and spaces.
  // Keep per-file admission, preserving the original resource and platform preflight, so ordinary CI does not report a missing environment as a product failure.
  "conversation-session/conversation-session-preinstalled-tools-python-resource.test.ts",
  "conversation-session/conversation-session-preinstalled-tools-rewrite.test.ts",
].map((spec) => spec.replace("/manual-review/pending/", "/"));

export const SSH_FORMAL_SPEC_GLOB =
  "./test/e2e/conversation-session/**/conversation-session-ssh-remote*.test.ts";
// Bug root cause: per-domain enumeration missed newly added candidate directories, making the single-process full set and the sharded formal set inconsistent.
export const MANUAL_REVIEW_SPEC_GLOB = "./test/e2e/**/manual-review/**/*.test.ts";

const REQUIRED_SSH_E2E_ENV = [
  "SPARK_E2E_SSH_HOST",
  "SPARK_E2E_SSH_USERNAME",
  "SPARK_E2E_SSH_PASSWORD",
];

export function hasRequiredSshE2EEnvironment(env) {
  return REQUIRED_SSH_E2E_ENV.every((name) => env[name]?.trim());
}

// Reason for the fix: remote queue cases have a clean target prepared per case by the harness (SPARK_E2E_SSH_CONTAINER is its marker).
// When Windows CI has only shared SSH credentials they were still included, and several shards upgraded/preempted each other on the same host,
// showing up as "updating", source-server-upgrade-required and missing containers. Without the harness they are excluded as a whole.
function hasSshHarnessE2EEnvironment(env) {
  return hasRequiredSshE2EEnvironment(env) && Boolean(env.SPARK_E2E_SSH_CONTAINER?.trim());
}

function isRemoteQueueFormalSpec(spec) {
  const normalized = spec.replaceAll("\\", "/");
  return remoteTargetSpecs.some((candidate) => normalized.endsWith(`/test/e2e/${candidate}`));
}

export function isSshFormalSpec(spec) {
  const normalized = spec.replaceAll("\\", "/");
  return (
    /\/conversation-session\/(?:[^/]+\/)*conversation-session-ssh-remote/u.test(normalized) ||
    isRemoteQueueFormalSpec(normalized)
  );
}

/** Environment admission of the default formal set: queue cases need the harness, and ssh-remote cases not yet queued need only credentials. */
export function isFormalSpecAdmittedByEnvironment(spec, env) {
  // Scenario globs recursively hit candidates; they must be excluded before shards expand into explicit files, and a directory move must not count as promotion.
  if (spec.replaceAll("\\", "/").includes("/manual-review/")) return false;
  // An ordinary SSH container does not imply systemd, real accounts, fault injection or old builds; special cases accept only per-file targeted runs.
  if (
    dedicatedFormalSpecs.some((candidate) =>
      spec.replaceAll("\\", "/").endsWith(`/test/e2e/${candidate}`),
    )
  )
    return false;
  if (isRemoteQueueFormalSpec(spec)) return hasSshHarnessE2EEnvironment(env);
  if (isSshFormalSpec(spec)) return hasRequiredSshE2EEnvironment(env);
  return true;
}

export function resolveEnvironmentGatedFormalSpecExcludes({ env, targeted }) {
  // Reason for the fix: SSH P0 depends on a real server, and including it in the default full run without credentials would only record a missing environment
  // as three product failures; an explicit targeted run still keeps the helper's fail-closed prompt for missing variables.
  if (targeted) return [];
  return [
    ...dedicatedFormalSpecs.map((spec) => `./test/e2e/${spec}`),
    ...(hasRequiredSshE2EEnvironment(env) ? [] : [SSH_FORMAL_SPEC_GLOB]),
    ...(hasSshHarnessE2EEnvironment(env)
      ? []
      : remoteTargetSpecs.map((spec) => `./test/e2e/${spec}`)),
  ];
}

/** A directory glob is a batch regression; only specifying files one by one overrides the environment gate and reports missing configuration as an error. */
export function isExplicitE2ESpecSelection(specs) {
  return specs.length > 0 && specs.every((spec) => !/[*?[{]/u.test(spec));
}
