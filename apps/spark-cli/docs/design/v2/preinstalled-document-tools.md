# Desktop preinstalled tools entry

Related spec: [Preinstalled tools](../../../../../docs/preinstalled-tools/README.md).

2026-10-29: this doc replaces the old `SPARK_PREINSTALLED_TOOLS_RECORD` contract. That variable is deleted, and the Agent no longer reads the install record.

## PATH and environment variables

When the desktop Local Host starts the local Agent it does two things:

1. Put the fixed entry directory `<data root>/.spark/preinstalled-tools/<release identity>/bin` (hereafter `<bin>`) at the very front of the Agent PATH. The Agent finds the preinstalled tools through PATH.
2. Inject `SPARK_PREINSTALLED_TOOLS_AVAILABLE=1`.

Rules for `SPARK_PREINSTALLED_TOOLS_AVAILABLE`:

- **Purpose**: it means "this computer can manage preinstalled tools in Help -> Preinstalled tools". A plugin uses it only to decide which hint to give when no tool is available: with this variable, hint to view "Help -> Preinstalled tools"; without it, keep the original install guidance. The lookup program does not use this variable.
- **Value**: fixed as `1`. A plugin only checks whether it is non-empty.
- **When injected**: the local desktop always injects it, regardless of install state and whether the current platform has resources. `<bin>` may temporarily not exist or be empty.
- **Priority**: the value given by the executing-side Host takes priority. Agent process management at the spawn boundary adopts only the Host's value, and does not inherit a same-name value from the user shell or the deployment command; when the Host does not inject it, even an inherited same-name value is cleared.
- **Environments that do not inject**: remote Hosts (SSH, WSL, Docker), the Web server and the standalone CLI do not inject this variable, and do not prepend `<bin>` to PATH.
- **Error behavior**: when the variable is absent or empty, the plugin handles it as an unmanaged environment and keeps the original install guidance. The CLI does not interpret this variable and does not schedule installs; the only exception is restoring `<bin>` to the very front under Windows Git Bash, see "Relation to the Bash snapshot".

```text
Desktop Local Host ── spawn Agent ──► env.PATH = <bin> + original PATH, env.SPARK_PREINSTALLED_TOOLS_AVAILABLE = 1
                                     │
Bash snapshot: the last line writes export PATH='<the Agent process PATH>', and rc file changes to PATH are overwritten
                                     │
Every Bash command: new shell -> source the snapshot -> look up programs by PATH -> the entry in <bin> is found first
Preinstall process ── add or remove entries in <bin> ──► takes effect on the next command, no Agent restart needed
```

## Relation to the Bash snapshot

- Except for Windows Git Bash, the PATH written by the snapshot is the PATH the Agent process received (`adapters/src/exec/shell-init-snapshot.ts`). So `<bin>` is first in every Bash command.
- What the snapshot fixes is the directory list, not the files in the directories. If an entry is written or deleted later, the next command of the same session sees the change.
- The snapshot PATH of Windows Git Bash is taken from the output of the login shell. The login profile puts `~/bin`, `/ucrt64/bin`, `/usr/bin` and the like in front (measured: `<bin>` ranked 9th), and Git ships `/ucrt64/bin/pdftotext`, which would preempt the preinstalled entry. So when the variable exists, the first item of the Agent PATH (that is `<bin>`) is moved to the very front of the snapshot PATH, and the other order is unchanged. The Agent process PATH cannot be used directly, otherwise `find` and `sort` of `C:\Windows\System32` would rank before `/usr/bin`.
- When snapshot creation fails, the command falls back to running with `-c -l`. In that case under Git Bash one line is added before the command, likewise putting `<bin>` first. On the fallback paths of other shells, the rc file may still change the order.

## Coverage

| Execution path | Sees `<bin>` and the variable |
| --- | --- |
| Bash, background Bash | Yes |
| hooks | Yes |
| MCP stdio servers started by the Agent | Yes, inherit the Agent environment; except when the MCP config sets PATH itself |
| Child processes started by the processes above | Yes |
| App terminal panel, remote workspace, standalone CLI | No |

The App <-> Agent protocol is not changed, the system prompt is not changed, and no Agent tool is added. Bash execution still goes through ExecutionPort and the existing permission chain.

## Verification

- CLI ExecutionPort: first establish the Bash snapshot, then create an entry in `<bin>`, and the next command can find it with `command -v`; after deleting the entry, the next command finds the system program or finds nothing. After the snapshot is established, `<bin>` is still at the very front of PATH.
- CLI ExecutionPort: `SPARK_PREINSTALLED_TOOLS_AVAILABLE` can still be read in new commands after the snapshot is established.
- MCP: the environment of a stdio server contains `<bin>`; when the config sets PATH itself the config prevails.
- Desktop provider replay candidate: read the Host-injected variable and PATH order from the local session; there is no such variable in a remote Agent process. Remote non-injection needs separate remote E2E evidence.
