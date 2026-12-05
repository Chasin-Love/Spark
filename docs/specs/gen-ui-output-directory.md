# Gen UI Fixed Output Directory

## Directory Contract

Generated files use the fixed output root directory provided by the execution-side Host, located by default under the application data directory in
`visualizations/`; the Agent does not fall back to the current working directory. The workspace identity (the
workspace path when absent) and the session ID together decide the session subdirectory under the root.

"Fixed directory" is an output location convention, not a workspace containment restriction. When the user opens Home, the file system root,
or another workspace that contains the application data directory, the output root provided by the Host is still valid. Code should not refuse initialization or reading because
the output root equals or lies inside the workspace. The generation guidance in the Skill is not modified.

The session subdirectory only organizes generated files and is not a read authorization boundary. When reading files in the fixed Host output root,
the path is not required to belong to the current workspace/session; after a fork inherits the parent session HTML path it can load directly,
with no need to copy files or rewrite history messages. widget state continues to be saved by the current workspace/session.

Paths outside the Host output root, subdirectories or file symlinks under the root, non-regular files,
illegal HTML fragments and files exceeding the size limit continue to be rejected. The Host output root itself may be resolved through a symlink, and after resolution
the same root check must still be run.

## Call Chain and Impact Surface

```text
Host provides the fixed root → derive the output directory by workspace/session → Agent init / generate
                                                           ↓
UI read request (may reference the parent session path)→ execution-side Host validates root and file → existing desktop sandbox
```

The original check misread "do not generate in the current directory" as "must be outside the workspace", causing the Home workspace's
Gen UI initialization to throw, which also blocked the skill catalog and message execution that depend on the same context initialization.

Another misreading treated the generated directory grouping as read isolation, so messages of a fork that keep the parent session path could not be displayed.

Remove the workspace containment restriction and the cross-session/workspace file read restriction, without modifying the skill,
fixed root selection or fork copy rules.

HTML reads for SSH / WSL / Docker / Server must go through the remote `gen-ui` RPC channel.
The forwarding registration and RPC contract of the Desktop Host must include this channel; when legacy mixed services are merged, the remote service must also be
explicitly chosen (`genUiService`), and the local output root must not be used to validate a remote path because the local services were expanded.
Read failures are returned as is, with no fallback to a local read and no removal of the output root check.

```text
Gen UI card → workspace services → Desktop Host forwarding → Source gen-ui.readDocument
                                                         ↓
                                              execution-side output root check / read
Gen UI card → desktop base services → widget state / prepareSandbox → desktop sandbox
```

The workspace identity, session ID and file path follow the original request; no cache, retry or file copy is added.
The desktop continuous and phone replayable chains keep their original boundaries. When the phone has no Gen UI sandbox it keeps showing
the existing desktop-only hint; the phone RPC allowlist is not extended. HTML is still read by the execution-side Host, and widget state
still belongs to the desktop host.

## Position in the Prompt

The session output directory changes with the session ID, so it is not written into system, only into the environment announcement
(` - Visualization directory for this session: <path>`, see
`apps/spark-cli/docs/design/v2/loop/meta-user-context.md`). App assembly directly reuses the effective enabled state of the official visualize plugin;
when disabled or uninstalled no output root is provided to the runtime. Therefore a new session injects neither the directory nor
the whole `Interactive views` of the Desktop section (including the control state notes), and no substitute "unavailable" hint is sent.
When enabled with a directory the existing notes are kept; the rest of the Desktop context stays unchanged.
On upgrade the old switch is turned off once per the [Visualize loading boundary](visualize-cli-loading.md), after which re-enabling is allowed.
Enable/disable follows the runtime assembly timing, history prompts are not deleted, and when an old session is resumed the existing environment delta may still revoke the old directory.
This change only controls context injection and does not change skills, file reads, rendering or state return.

```text
Parent session  system（snapshot, no directory） + # Environment … Visualization directory: <parent dir>
  │ fork: copy history and prompt snapshot, and write an environment update after the copied history
  ▼
Child session  system bytes same as the parent session
        # Environment update
         - Visualization directory for this session: <child dir> (was <parent dir>)
```

Reason: system is frozen by the prompt snapshot, and the snapshot is copied to the child session on fork. When the directory stays in the Desktop section of system,
the child session would keep sending the parent session directory, and generated files would be written into the parent session directory. After moving to the environment announcement, system can be frozen as a whole,
and directory changes are announced by environment updates. The environment update is written into the child session at fork time, without waiting for the child session's next input attachment collection:
the child session's first request may be a new-turn notice, a new-turn notice does not collect attachments, and the model would write files to the parent session directory.
The baseline takes the latest environment announcement in the child session's model view (after the last compaction); when the view has no environment announcement nothing is written,
and the child session's next announcement sends the full block; when there is an announcement but no directory and the fork carries no target working directory, nothing is written either.

When forking to another working directory (managed worktree, see `docs/git/worktree.md`), the child session directory is computed from the child session's working directory:
the directory is decided by the workspace identity (the workspace path when there is no identity) and the session id. A local worktree child session has no
workspace identity, its workspace path is the working directory, and it uses the same key as the child session's own announcement. The same environment update
also writes the new `Primary working directory`; when the parent session announcement has no directory, a fork carrying a target working directory also writes this update.
The update is written the same way as an ordinary environment announcement: when the baseline has no full block a full block is written, and when the Desktop section wording changes the new wording is included as well.

## Regression Verification

- CLI assembly tests capture the actual model request: the plugin is off by default, and when explicitly enabled the directory and notes are kept; with no explicit config, disabled, uninstalled and with the plugin globally off nothing is injected, and other Desktop notes are kept.
- CLI unit tests cover: system has no Desktop section or directory; the full environment block has the directory and Desktop section; after fork the child session system bytes do not change,
  the child session history carries a directory environment update after the copied messages and before the fork hint, nothing is written when the environment announcement is only before compaction; a directory line is added when old environment metadata has no directory;
  when forking to another working directory, the directory in the update equals the directory computed by the child session runtime itself, and the new working directory is written.
- Path unit tests cover the output root inside the workspace, equal to the workspace, the workspace being the file system root, and
  local / SSH workspace identity; relative paths are still rejected.
- File read tests cover a workspace containing the output directory, cross-session/workspace reads, root alias
  resolution, and the existing root escape, symlink, file type and size limits.
- The existing Electron Gen UI E2E sets the workspace as an ancestor of the output root, verifying real file reads,
  rendering and page interaction; when switching sessions it references the same parent session file, verifying the load semantics of fork history.
  This is a local fixture of the remote identity and does not represent real SSH transport or full fork command verification.
- Remote service regression goes through the two real RPC segments Source → Desktop Host → Renderer, covering SSH / WSL /
  Docker / Server, legacy merging, original identity pass-through and read error pass-through; the phone channel still rejects Gen UI.
- The Electron fixture uses different local and execution-side output roots, and uses the production Renderer service merge function.
  It verifies remote HTML rendering, cross-session remount, widget state saved on the desktop, and the phone hint without a sandbox.
  The fixture verifies service routing and the real Electron sandbox, and does not replace real SSH network or cross-OS real-device verification.
