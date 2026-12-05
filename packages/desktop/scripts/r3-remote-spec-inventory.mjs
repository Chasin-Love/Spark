// The shared list and parsing of the full R3 remote e2e server queue (harness/remote/run-all-remote.sh):
// the dedicated fixture exceptions are for run-queue.mjs to report as blocked, and the queue target type is for formal regression to filter the specs that need SSH.

/**
 * Exceptions that belong to remote specs but whose fixtures the existing tiers of the full queue cannot construct (relative to test/e2e).
 * run-queue.mjs reports these specs as blocked and keeps them in the plan denominator, without requiring them to be queued into run-all-remote.sh;
 * each entry must state what the queue lacks, and once the harness is completed it is removed from here and queued.
 */
// Root cause: the queue already creates a clean user for every case, but an old exception still appended a same-named result, overwriting the real install-progress result.
// The three-screen wizard has its home specified by the queue as the first directory, and no longer depends on a manual fixture.
export const DEDICATED_FIXTURE_SPECS = [
  // The queue lacks the E-SVC target: it needs a privileged container with systemd as PID 1 and a resident user manager.
  // Run locally: R3_DAEMON_SERVICE_CASE=<sub-scenario> node harness/remote/run-local-docker.mjs --systemd <spec>.
  "conversation-session/remote/installation/conversation-session-r3-daemon-service-fallback.test.ts",
  // Also needs the E-SVC target: delete and reinstall the server root when the daemon runs as an OS user service (A4).
  // Run locally: node harness/remote/run-local-docker.mjs --systemd <spec>.
  "conversation-session/remote/installation/conversation-session-remote-server-root-replaced-ssh.test.ts",
  // Also needs the E-SVC target: a second user service in an independent PID namespace inside the same container simulates another host sharing the home.
  // Run locally: node harness/remote/run-local-docker.mjs --systemd <spec>.
  "conversation-session/remote/execution/conversation-session-remote-shared-root-peer-host-ssh.test.ts",
  // Needs independent SSH targets prepared at the same time for two-factor verification, a Windows shell, a garbled-output shell and riscv64.
  "conversation-session/remote/installation/conversation-session-ssh-unsupported-target-errors.test.ts",
  // Needs real v3.16.3 Desktop/Server/Agent builds and an old-version archive; an ordinary clean container is not enough to run it.
  "conversation-session/runtime/conversation-session-release-3163-upgrade.test.ts",
];

/** Scenarios already queued but needing an account, build environment or fault injection supplied case by case; they cannot enter ordinary SSH batch runs. */
export const QUEUED_SPECIAL_ENVIRONMENT_SPECS = [
  "conversation-session/remote/configuration/conversation-session-r3-live-zapi.test.ts",
  "conversation-session/remote/configuration/conversation-session-r3-live-bigmodel-team.test.ts",
  "conversation-session/remote/installation/conversation-session-r3-install-environment.test.ts",
];

/**
 * Extract the specs placed in the queue from the server queue script text. The queue uses three spellings: `$PENDING/<name>`, `$FORMAL/<name>`
 * and the full `test/e2e/...`; here they are all normalized to paths relative to test/e2e.
 */
function extractQueuedSpecs(queueSource) {
  const queued = new Set();
  for (const match of queueSource.matchAll(/\$PENDING\/([\w.-]+\.test\.ts)/gu)) {
    queued.add(`conversation-session/manual-review/pending/${match[1]}`);
  }
  for (const match of queueSource.matchAll(/\$FORMAL\/([\w.-]+\.test\.ts)/gu)) {
    queued.add(`conversation-session/${match[1]}`);
  }
  for (const match of queueSource.matchAll(/test\/e2e\/([\w./-]+\.test\.ts)/gu)) {
    queued.add(match[1]);
  }
  return [...queued].sort();
}

/** The environment gate of the default formal regression reuses the queue's target types; the none tier needs no SSH. */
export function extractRemoteTargetSpecs(queueSource) {
  return [
    ...new Set(
      queueSource
        .split("\n")
        .filter((line) => /^\s*run_(?:case|git_case|dual_case|docker_case|env_case)\s/u.test(line))
        .flatMap((line) => extractQueuedSpecs(line))
        .map((spec) => spec.replace("/manual-review/pending/", "/")),
    ),
  ].sort();
}
