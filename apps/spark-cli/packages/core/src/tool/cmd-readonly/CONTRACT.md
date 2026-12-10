# CMD read-only decision

When the session shell is `cmd` or `legacy-shell`, the `Bash` tool cannot use the Bash AST to decide read-only (`type # & python x.py`
leaves only `type` in Bash). This module makes a conservative decision by CMD syntax, and is called only by `resolveBashPermissionCapability` in `bash.ts`.

- Applies only when the actual executor is cmd.exe: `cmd` on Windows whose path matches Node's cmd regex, or `legacy-shell` on Windows
  (falling back to `ComSpec ?? cmd.exe`). The shell must also be a full path with a drive letter, and after realpath equal the cmd.exe under `%SystemRoot%` System32 /
  SysWOW64; the bare name `cmd.exe` is not accepted. `legacy-shell` on POSIX is `/bin/sh`, and always returns false.
- Only accepts a single simple command made of allowlisted characters; commands are limited to `dir`, `type`, `findstr`, `where` and read-only git subcommands.
- For external programs, the working directory and the PATH directories inside the workspace must have no same-named program, and the PATH entries must be full paths with a drive letter (`C:\…`, UNC is not accepted); UNC / `\??\` paths and device names are rejected.
- Anything that cannot be decided returns false; prefix/wildcard allow is not loosened, and deny/ask matching and the guarded dangerous-command decision are not affected.
- When a test needs to simulate Windows, use `setCmdReadonlyHostForTest`, and pass `undefined` to restore it afterwards.

For the rules and allowlist see `apps/spark-cli/docs/design/v2/tool/04-bash.md` "read-only Bash allowlist";
Runtime regression is in `tests/bash-cmd-readonly-policy.test.ts`.
