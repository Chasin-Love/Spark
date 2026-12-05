# 03: Local Docker remote E2E runner

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** On their own machine (currently mainly an Apple Silicon Mac, Linux also supported), a developer completes these 3 steps with one command, with no dedicated Linux server, VPN, Xvfb, or code sync needed:

1. **Build the Linux remote packages**: run `SPARK_ENV=test pnpm prepare:remote-assets:linux`, building only `linux-x64` and `linux-arm64`. See [Bootstrap commands](../../bootstrap.md) for usage.
2. **Create a Linux container simulating a remote machine**: reuse the existing `zcode-remote-ssh` image (sshd + `dev` user), bind the port to `127.0.0.1` only, set a random password.
3. **Run the E2E**: start wdio locally on the given spec. Electron connects to the container over SSH, installs the matching-arch Linux package into the container, and executes operations against the real remote zcode-server; cases assert by reading files inside the container via docker exec.

The container is deleted when the run ends, and also on failure or interruption. All data-sync E2E runs through it.

**Blocked by:** None (can start immediately).

```text
Dev machine (local)
 ├─ ① SPARK_ENV=test pnpm prepare:remote-assets:linux
 │     └─ mock-cdn/releases/<version>/: descriptor (listing only the two Linux targets) + linux-x64 and linux-arm64 packages
 │        + runner build credential (SPARK_ENV=test, source fingerprint)
 ├─ ② docker: create Linux container zcode-remote-ssh:test (architecture follows the Docker host, linux/arm64 on Apple Silicon)
 └─ ③ wdio --spec (declares only Linux targets needed)
        ├─ Electron (SPARK_ENV=test, running natively on this machine, no Xvfb on non-Linux systems)
        │    └─ SSH ──▶ 127.0.0.1:<fixed port for this run> ──▶ container: install Linux package, start remote zcode-server
        └─ assertions ── docker exec ──▶ /home/dev/.spark inside the container
End / failure / interruption → delete container
```

## Acceptance criteria

### Building the Linux remote packages

- [x] The runner packages with `SPARK_ENV=test pnpm prepare:remote-assets:linux`, not the all-platform `prepare:remote-assets`.
- [x] Repackage on every run by default. Reuse only when the build credential proves both "the artifact is a test build" and "the source matches this run". Rebuild whenever unprovable, avoiding misuse of a production package built during development or a package built from old source.
- [x] The runner declares to wdio that "this run only needs Linux targets". After the declaration, wdio's remote-asset readiness check becomes: read the descriptor, confirm it lists `linux-x64` and `linux-arm64`, and confirm the corresponding packages exist. When missing, call the Linux entry (`SPARK_ENV=test`), not the all-platform entry.
- [x] Without this declaration (server queue, CI), wdio's readiness check and auto-prepare behavior stay unchanged.

### The Linux container

- [x] Build the image automatically when absent, reuse it directly when present. The image definition is shared with the server harness as a single copy; no second Dockerfile.
- [x] Create a fresh container per run, with a unique suffix in its name and the existing e2e label; concurrent runs do not interfere.
- [x] Set a random password per container. The password reaches wdio only via environment variable, is never written to a file, and is redacted in logs.
- [x] The host port is fixed within this run and does not change across container stop / start. A helper for taking the device offline and back is provided for cases simulating disconnection.
- [x] Provide a docker exec helper for cases to read files and directories inside the container and modify permissions, to inject faults like write failures.

### Running the E2E

- [x] One command runs against one or more specs; without a spec it gives a clear usage error instead of defaulting to the full suite.
- [x] The injected `SPARK_E2E_SSH_*` environment variables match the server runner: host, port, username, password, workspace path(s), container. Cases need not distinguish local from server runs.
- [x] Non-Linux systems start wdio directly without Xvfb; on Linux without a graphical environment, the existing Xvfb wrapper applies.
- [x] Delete this run's container on finish, failure, or interruption (Ctrl+C); leftover same-label containers can be cleaned up with one command.
- [x] Fail directly with a readable reason when Docker is not installed or not started, or dependencies are missing, without entering packaging or wdio.

### Boundaries and documentation

- [x] No dependency on VPN, real accounts, or model replay tunnels; cases needing these still go through the server queue, which this runner does not promise to support.
- [x] No change to the existing behavior of the server queue (`run-queue` / `run-all-remote`).
- [x] Document the following in the harness README:
  - usage, and what each of the 3 steps does;
  - prerequisites: Docker Desktop started, dependencies installed;
  - limitations: same-machine simulation, Windows dev machines unsupported;
  - after running the E2E, the release directory holds test packages; before returning to `pnpm dev:desktop`, run `pnpm prepare:remote-assets:linux` once more (production by default).
- [x] Add tests before changing code.

## Verification

- Unit tests:
  - a descriptor listing only Linux targets passes the readiness check in "Linux only" mode;
  - "Linux only" mode never calls the all-platform entry; undeclared behavior is unchanged;
  - packaging passes `SPARK_ENV=test`; a build credential showing production or a source change triggers a rebuild;
  - environment variable injection, password redaction, no Xvfb on non-Linux, error reporting when Docker is unavailable, and cleanup logic (with fake docker and pnpm executors).
- Local hands-on run (Apple Silicon Mac, current version has no release directory yet):
  - run an existing SSH remote case with the runner, for example the SSH P0 connection case;
  - confirm only the two Linux packages are produced and no darwin package is built; the container is linux/arm64 and the installed package is `linux-arm64`; the case passes; no leftover containers after the run;
  - run again and confirm the existing package is reused when the source is unchanged; press Ctrl+C midway and confirm the container is deleted.
