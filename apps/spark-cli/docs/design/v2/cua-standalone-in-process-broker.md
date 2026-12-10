# Computer Use for the Standalone CLI: In-process Broker

Status: first stage (macOS, Windows; the darwin / win SEA single-file release can be used directly; running from source needs the addon specified explicitly).

## Background

When the desktop app starts the CLI (`app-server --stdio`) it injects a set of CUA credentials: the broker socket and the plugin authority.
The CLI captures them into an in-process snapshot, then injects them in a targeted way into the official `node_repl`; `node_repl` connects to the signed
`ZCode Computer Use` Helper. When the user runs `zcode` directly in a terminal there is no such set of credentials, `node_repl`
does not create a CUA runtime, and Computer Use is unavailable.

The external Helper cannot be used by the standalone CLI (measured 2026-11-13):

- The SDK lazy start uses `open` to launch the installed Helper, and the Helper start gate requires the launcher to be a signed Spark, so it refuses to start outright;
- Even if the Helper is already running, the peer gate requires the connecting process and its responsible process to be signed by an allowed Team, and an unsigned node is rejected.

Loosening these two gates would let any process of the same user borrow Spark's existing TCC authorization, affecting all users who have Spark installed, so they are not loosened.
The in-process approach has a similar risk, but with a different scope; see "Security Boundary and Accepted Risk".

## Approach

The standalone CLI runs the broker inside the `node_repl` process (the same `runHelper` implementation as the Helper), connecting to itself:

```
spark (top-level CLI, darwin or win32, no host credentials received)
  │ self-signed credential group { socket: "in-process", pluginAuthority: <random> }
  ▼
bootstrap ── same as desktop: injects the credentials into the env of the official node_repl
  ▼
spark __zcode-plugin-host → node_repl-host
  │ socket == "in-process"
  ├─ first CUA call: startInProcessComputerUseBroker (this process, random socket)
  └─ createComputerUseRuntime ── unix socket / named pipe ──▶ same-process broker
macOS TCC principal: the terminal App that launched spark; Windows has no TCC
```

### Mode Detection (single entry: CLI `main.ts`)

When all of the following conditions are met, the CLI self-signs a credential group:

1. Top-level CLI process: not a protocol server (`app-server` / `agent-server` / storage migration), not `__zcode-plugin-host`;
2. `process.platform` is `darwin` or `win32`;
3. No host credentials were captured after entry cleaning.

A protocol server never self-signs: desktop and SSH/WSL/Docker remote all go through a protocol server, and the CLI on a remote machine
must not go control the remote desktop because credentials are missing. The credentials exist only in the in-process snapshot and are not written back to any child process env;
`node_repl` gets them the same way as in the desktop mode (bootstrap targeted injection → plugin-host verifies then restores).

### No New Environment Variable

The socket field uses the sentinel value `in-process` (the CLI-side constant `SPARK_CUA_IN_PROCESS_BROKER_SOCKET` is in `@spark/shared/runtime-env`; the node_repl-side constant `IN_PROCESS_BROKER_SOCKET` is in `@spark/cua/broker/socketPath`, because the node_repl bundle must not pull in shared's runtime-env, and the two places are pinned equal by tests), reusing the existing
`SPARK_CUA_PERMISSION_BROKER_SOCKET`. The downstream authority validation, the official CUA server determination and the plugin-host
restore logic need no change.

### In-process Broker (`startInProcessComputerUseBroker` of `@spark/cua/broker/server`)

- The native addon is loaded and listening only on the first CUA call; reused afterwards. A startup failure is not cached, and is retried on the next call.
- socket: `mintBrokerSocketPath()`. On macOS it is a randomly named unix socket in a user-private 0700 directory; on Windows it is a randomly named named
  pipe (`\\.\pipe\zcode-cua-helper-<hex>`). One per `node_repl` process, with no conflict between them.
- No peer validation is installed, and there is no token handshake. This is an accepted risk, not "no risk"; see "Security Boundary and Accepted Risk".
- No socket singleton lock and no idle self-exit; the lifecycle follows the `node_repl` process, and it stops on `dispose`.
- No `process.exit` / signal handlers are registered: the host process lifecycle is managed by `node_repl`.
- No virtual cursor or PiP (first stage).
- Uses the user-level controller lease (`createCuaControllerLease`). Acquired on the first action, and released only when the `node_repl` process exits.
  Which concurrency it blocks and which it does not is in "Concurrency Control".

### Permissions

macOS: when the Accessibility / Screen Recording permission is missing, the authorization target is the **terminal App** (Terminal, iTerm, Orca and so on), not Spark.
Windows: there is no TCC and no authorization is needed; but when spark runs with normal privileges, UIPI does not allow it to send input to, or read the
UI tree of, a program running as administrator.
`get_app_state` defaults to `include_screenshot=false`; no image does not mean the Screen Recording permission is missing.

## Security Boundary and Accepted Risk

The broker listens on a local socket, does not validate the peer identity after a connection, and on receiving a request performs AX reads, screenshots and input with this process's identity.

| Platform | Who it blocks | Who it cannot block | Consequence |
|---|---|---|---|
| macOS | Other users (runtime directory 0700) | Any process with the same uid. A random file name does not block it, since `readdir` can list it | A same-uid process without TCC authorization (a LaunchAgent, a child process of another App, an implanted dependency) can borrow the **terminal App**'s Accessibility and Screen Recording authorization: take screenshots, read the UI tree, send keyboard and mouse |
| Windows | Relies on the default ACL of the named pipe (the effect on other users has not been verified separately) | Any process of the same user | A process of the same user and the same integrity level can already call UIA and send input directly, so it is not an extra privilege escalation |

Exposure window: from the first CUA call until `node_repl` exits. A session that has not used CUA does not listen.

Why it is accepted (first stage):

- The requirement is "a colleague gets one binary and can use it", and it explicitly accepts that the CLI form does no external authentication for now.
- The impact is limited to users who actively run the standalone CLI and have granted the terminal permission on macOS; users who only use the Spark client are not affected. The signature gate of the desktop Helper
  (the Background section) stays as is.

The risk acceptance is recorded in the MR description of this feature. If any of the following conditions holds, peer validation must be added first before widening use:

- The standalone CLI enables computer-use by default, or is released to external users;
- The broker's exposure window becomes longer (for example a resident background process).

Optional fixes (not implemented):

1. Check that the peer pid equals this process's pid. The caller is the same-process Worker bridge, and native already has `getPeerCredentials`.
2. Require the connection to first present a token private to this process such as `pluginAuthority`, otherwise refuse to dispatch.

## Concurrency Control

The controller lease is a user-level file lock. Whoever takes part in it is mutually exclusive:

| Combination | Mutually exclusive | Notes |
|---|---|---|
| macOS: standalone CLI <-> desktop Helper | Yes | The latecomer receives `CUA_CONTROLLER_BUSY` |
| macOS: two standalone CLIs | Yes | Same as above |
| Windows: standalone CLI <-> desktop Helper | **No** | The desktop Windows Helper (`runWindowsDevHelper`) does not use the controller lease, and both sides can send keyboard and mouse at the same time, interrupting each other |
| Windows: two standalone CLIs | Yes | But see the takeover problem below |

Known limitations (not fixed in the first stage):

- **Long hold time**: the lease is released only when `node_repl` exits. On macOS, when a spark in the terminal has used CUA once and has not exited, the desktop's
  CUA keeps returning `CUA_CONTROLLER_BUSY`. The desktop cannot take over either: before takeover it must confirm the holder is the real Helper App
  (`helperPidEvidence`), the in-process broker does not satisfy that, and the takeover fails. The user needs to quit the spark in the terminal.
- **Takeover on Windows does not verify identity**: `helperPidEvidence` on non-darwin platforms directly assumes the holder is the Helper, and on takeover it sends `SIGTERM` to the holder
  pid; on Windows pid reuse cannot be detected. When the holder has exited and the pid was reused by another process, the takeover may terminate an unrelated process.
- Fix directions: release the lease after an action ends or after some idle time; add a fail-closed branch to the Windows identity check; make the desktop Windows Helper
  use the lease.

## Platforms

- macOS, Windows: supported in this stage. The Windows desktop Helper is itself a node process running `runHelper`, and the in-process broker is the same implementation as it,
  just without fork and without the Windows Helper composition root (`runWindowsDevHelper`).
- Linux: does not self-sign, behavior unchanged (CUA unavailable).

## Release Artifact (SEA)

Only the SEA of the darwin and win targets (`darwin-arm64`, `darwin-x64`, `win-arm64`, `win-x64`) embeds the `computer-use`
plugin; the linux target does not embed it, behavior unchanged. The plugin seed carries two more kinds of runtime files besides the source plugin files:

| seed path | Source | Purpose |
|---|---|---|
| `native/ax_native.node` | The darwin target is compiled in isolation per target on a macOS host; otherwise taken from `packages/spark-cua/build/Release/ax_native.node` | AX / screenshot / input primitives of the in-process broker |
| `node_modules/<sharp runtime closure>` | The same `resolveSharpRuntimePackageNames(target)` as the desktop | Screenshot encoding |

- When building the darwin target on a macOS host, `build-sea` every time copies `binding.gyp` and `src/native` to that target's
  SEA staging directory, runs `node-gyp rebuild --arch=<arch>` there, and packages the output. It neither reads nor changes
  `packages/spark-cua/build`: desktop development and E2E use that host-architecture addon, and switching architecture midway in `--all` would invalidate them;
  each rebuild also guarantees that what is packaged is the current source, not depending on which architecture `build/Release` happened to be. When compilation fails that target is aborted.
- The win target still takes `build/Release` (this stage only auto-compiles macOS; the win addon needs MSVC and can only be compiled on Windows).
  So `pnpm build:sea` without a platform argument on macOS fails on the win target, and the error suggests
  using `--darwin --linux` to build only those two platforms; on a Windows host `node-gyp rebuild --arch=<arch>` is run first as usual.
- The build-time check requires the addon's architecture to match the target (darwin reads Mach-O, win reads the PE machine); on a mismatch that target is aborted,
  and no binary lacking CUA is produced.
- `ci-cli-sea.mjs` first rebuilds the addon with `node-gyp rebuild --arch=<arch>` for darwin / win targets, then builds the SEA. The CI macOS
  runner is arm64 and the Windows runner is x64, and cross-architecture all relies on this step (the same approach as the desktop `build:cua-helper` and `build:windows`).
  The darwin target is also rebuilt in isolation once inside `build-sea`, so this CI step is redundant for darwin; CI is left unchanged for now.
- The open-source placeholder producer has no addon: when a placeholder package is detected `computer-use` is not embedded and nothing is compiled.
- Runtime lookup: on the first CUA call node_repl checks `$SPARK_CUA_PLUGIN_ROOT/native/ax_native.node`, and if it exists hands it to the
  broker. sharp is resolved from `node_modules` under the plugin root.
- When running from source (`tsx main.ts`) the plugin root has no `native/`, and the addon's default lookup goes up from `process.argv[1]` (the CLI entry) to find
  `build/Release`, and does not find the artifact under `packages/spark-cua`, so the first CUA call reports `ax_native.node not found`.
  Running from source must set `SPARK_CUA_HELPER_ADDON=<repo>/packages/spark-cua/build/Release/ax_native.node` (development only,
  an existing variable, not a new one).

### After a Colleague Gets the Binary

macOS：

1. `xattr -d com.apple.quarantine ./zcode && chmod +x ./zcode` (the SEA only has an ad-hoc signature);
2. `./zcode login`；
3. In System Settings, turn on "Accessibility" and "Screen Recording" for the terminal App that runs spark, and restart the terminal.

Windows: use directly after `.\zcode.exe login`; when SmartScreen blocks it, choose "Run anyway".

## To Do

- The guidance text when a permission is missing points to the terminal App.
- Peer validation ("Security Boundary and Accepted Risk").
- Lease release timing, Windows takeover identity check, connecting the Windows desktop Helper to the lease ("Concurrency Control").

## Verification

- `node-repl-host`: the sentinel value goes through the in-process broker; a real socket goes to the external Helper (original behavior).
- `shared`: self-signing takes effect only when there are no host credentials, and does not override host credentials.
- CLI: the protocol server and plugin-host do not self-sign.
- SEA: the seed of darwin / win targets contains `native/ax_native.node` and sharp; linux does not contain `computer-use`; the build fails when the addon architecture does not match.
- Windows: on a real Windows, call `list_apps` / `get_app_state` / click with the `js` tool of the node_repl MCP (the preview VM cannot reach the model interface, so it does not go through the model). **Not yet done.**
- End to end: run `zcode` in a terminal (once with source and once with the SEA binary), and let the model call `list_apps` / `get_app_state`.
