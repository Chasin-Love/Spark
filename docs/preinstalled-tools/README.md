# Preinstalled tools

Status: ready-for-agent

2026-10-29: This document is the general spec for preinstalled tools. It replaces the shared contract in [01 — LibreOffice preinstall](../issues/document-tool-preinstall/01-libreoffice-preinstall.md). The design decisions were confirmed one by one, and the user approved it on review on 2026-10-29. The implementation tickets are [02 to 14](../issues/preinstalled-tools/02-agent-bin-entry-libreoffice.md). This document is also the local Issue, with no separate duplicate body.

| Spec                                                                               | Content                                                                   |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [Python](python.md)                                                                | Interpreter, preinstalled packages, overlay, how plugins call it          |
| [LibreOffice](libreoffice.md)                                                      | Official package conversion, bundled fonts, unified plugin entry          |
| [Poppler](poppler.md)                                                              | pdftoppm and other commands, path rewriting at install, font config       |
| [Pandoc](pandoc.md)                                                                | Official binaries, per-platform versions                                  |
| [qpdf](qpdf.md)                                                                    | conda-forge source                                                        |
| [Agent-side entry](../../apps/spark-cli/docs/design/v2/preinstalled-document-tools.md) | `SPARK_PREINSTALLED_TOOLS_AVAILABLE`, PATH and the Bash snapshot          |
| [Official document plugins](../document-skills-plugin.md)                          | Plugin source and dependency boundary                                     |
| [Legal review](../issues/preinstalled-tools/01-license-review.md)                  | To-do before a resource enters the official catalog                       |

## Goal

The document plugins depend on Python, Poppler, Pandoc, qpdf and LibreOffice. The user's computer does not necessarily have these programs. If the Agent installs them in the middle of a task, the task gets slower and is more likely to fail.

Spark prepares these programs in the background on this machine for the Agent to use. There are only three rules:

1. The preinstalled version of a tool is ready, and that tool's "Agent uses the preinstalled version" switch is on: the Agent uses the preinstalled version.
2. Otherwise: the Agent uses the program already on this computer.
3. Neither exists: the plugin first says the preinstalled version is not ready or has been turned off, then the user chooses to wait for the preinstall or to handle it the plugin's original way (for example install per setup.md). The prompts of all five tools are the same.

Preinstalling does not replace the tools and libraries the plugins depend on, for example it does not swap the Python packages a plugin uses for other packages. The way plugins call tools and the guidance when a tool is missing can change.

Adding a tool only adds a catalog entry, a resource converter and a tool spec, and does not change the code of the preinstall chain. No branch written by tool name appears in the chain code.

## Tools in this phase

| toolId        | Display name | Entry                                           | Entry type | Spec                             |
| ------------- | ------------ | ----------------------------------------------- | ---------- | -------------------------------- |
| `python`      | Python       | `forge-python`                                  | dedicated  | [python.md](python.md)           |
| `qpdf`        | qpdf         | `qpdf`                                          | preemptive | [qpdf.md](qpdf.md)               |
| `pandoc`      | Pandoc       | `pandoc`                                        | preemptive | [pandoc.md](pandoc.md)           |
| `poppler`     | Poppler      | `pdftoppm`, `pdftotext`, `pdfimages`, `pdfinfo` | preemptive | [poppler.md](poppler.md)         |
| `libreoffice` | LibreOffice  | `forge-soffice`                                 | dedicated  | [libreoffice.md](libreoffice.md) |

The order in the table is the catalog order, the dialog card order and the automatic preparation order. Python comes first because the plugin scripts and the LibreOffice unified entry both need it. The rest are ordered from small to large by size.

Rule for choosing the scope: a dependency the plugin main flows actually call must be preinstalled, even if the plugin does not list it or has not installed it. Optional dependencies that the plugin says to "ask the user before installing" are not preinstalled. For what is out of scope, see "Out of scope for this phase".

## Terms

- **Tool**: a group of related programs, identified by `toolId`, for example `poppler`.
- **Resource**: a fixed-version archive of a tool for a set of platforms, identified by `resourceId`. The content of a `resourceId` never changes; changed content must use a new `resourceId`.
- **catalog**: the list of tools and resources built into the App at build time.
- **Entry**: a small script in the fixed entry directory `bin/` that forwards the call to the preinstalled program.
  - **Preemptive entry**: the entry name is the same as the system command name, for example `pdftoppm`. `bin/` is placed at the very front of the Agent PATH, so the Agent finds it first.
  - **Dedicated entry**: the entry name has the `forge-` prefix, for example `forge-python`. It is used only when a plugin calls it explicitly, and does not change the user's `python3`.
- **Release identity**: `production`, `preview`, `development`. Each release identity uses its own root directory. The identity is decided by the runtime environment and the product flavor, not by the backend environment.
- **Install record**: `tools/<toolId>/installation.json`. It is the only source of truth for "which version of this tool is installed now".
- **Auto preinstall**: a global switch, on by default. It decides whether preparation starts automatically when the App starts.
- **Agent uses the preinstalled version**: one switch per tool, on by default. It decides whether the Agent uses the preinstalled version of this tool.

## Sources of truth and derived results

```text
Only sources of truth (written only by the preinstall process)    Derived results (rebuilt by the preinstall process from the left)
catalog (built into the App, read-only)             ──► target resource of each tool
Setting: auto preinstall                            ──► whether to queue preparation when the App starts
Setting: each tool's "Agent uses the preinstalled version" ─┐
Install record tools/<id>/installation.json         ─┴► that tool's entry in bin/
                                                        entry exists = record valid and switch on
Agent PATH = bin/ + original PATH                   ← injected once by the Host when it starts the Agent, unchanged afterwards
```

- Entries are derived only from "install record + switch" and do not read the catalog. After an App upgrade, the old version's entries stay valid until the new version is ready (see "Upgrade").
- The install record stores the entry definitions. The entry definitions are copied from the resource manifest at release time, so the old version's entries are still generated by the old version's definitions.
- Main, the Host and the UI do not keep a second copy of "installed" or "switch".

## Directory

```text
<data root>/.spark/preinstalled-tools/<release identity>/
├─ bin/                                  fixed entry directory, written only by the preinstall process
│   pdftoppm pdftotext pdfimages pdfinfo qpdf pandoc forge-python forge-soffice
│   (on Windows each entry is <name>.exe and <name>.shim, plus .retired/)
└─ tools/<toolId>/
    ├─ installation.json                 install record, i.e. the release point
    ├─ versions/<resourceId>/            version directory: the unpacked resource
    └─ staging/                          temporary area
```

- The data root defaults to the user's home directory; the rules for a custom data directory are unchanged.
- The path contains no App version. When the App upgrades and a tool's target `resourceId` is unchanged, the existing install is reused directly and nothing is downloaded again.
- The subtree of each tool is independent of the others. Preparation, cleanup, deletion and in-use checks act only on this tool.
- Writable directories a tool needs live inside its own version directory and are created and deleted with the version. For example Python's overlay, see the [Python spec](python.md#overlay).

## Catalog and resource manifest

The catalog is a list of tools. Each tool has a `toolId`, a `displayName` and some resources. The manifest fields of each resource are as follows.

| Field                             | Meaning                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toolId`, `resourceId`, `version` | Resource identity                                                                                                                                    |
| `platforms`                       | List of applicable platforms, each item is `{platform, arch}`                                                                                        |
| `binaryArch`                      | Architecture of the program itself. It can differ from the applicable platform, for example an x64 resource declared for Windows arm64 and run through system emulation |
| `archive`                         | Format is fixed to `tar.gz`; byte size, SHA-256, `path` (a POSIX path relative to the download base, see "Download address")                         |
| `installedSizeBytes`              | Bytes after unpacking, also the upper limit during unpacking                                                                                         |
| `requiredFiles`                   | Relative paths that must exist after install; must include all entry targets                                                                         |
| `rewrite`                         | Optional. Files to rewrite at install: `{path, placeholder, mode}`, where `mode` is `text`, `binary` or `binary-dir-prefix`                         |
| `entries`                         | List of entries: `{name, target, args, env}`. Each `env` item is `set`, `default` (takes effect only when the caller has not set it) or `unset`    |
| `runtimeChecks`                   | List of run checks, at least one: `{entry, args, expectedOutput, timeoutMs}`                                                                         |

Path fields are all POSIX relative paths inside the resource, and may not contain empty segments, `.`, `..`, backslashes or drive letters. `args` and `env` may use the following placeholders, which the preinstall process replaces when used:

| Placeholder                              | Value                                                                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `${INSTALL_DIR}`, `${INSTALL_DIR_URL}`   | Absolute path of the version directory, and its file URL                                        |
| `${CHECK_TEMP_DIR}`, `${CHECK_TEMP_URL}` | A temporary directory created separately for each run check, and its file URL; deleted after the check ends |

`entries[].target` is a path relative to the version directory. Each `env` item uses `{name, action, value}`, where `action` is `set` or `default`; `unset` uses `{name, action}` without `value`. `archive` uses the fields `format`, `sizeBytes`, `sha256` and `path`.

Catalog validation:

- `toolId` is unique; one tool has at most one resource on the same platform.
- Entry names of all tools are different from each other. Names starting with `forge-` are dedicated entries, the rest are preemptive entries.
- `requiredFiles` contains all entry targets; `runtimeChecks[].entry` must be an entry of this resource.
- The catalog accepts only `archive.path`, and does not accept a full download address, an explicit download list or regional grouping.

### Download address

The catalog does not write full addresses. Main builds the download address by joining `archive.path` onto an ordered list of download bases, one candidate per base:

```text
candidate address = <base>/<archive.path> (path is URL-encoded segment by segment)

Base list:
  SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL is set ──► use only it (comma separated, in the written order)
  not set ──► https://cdn-forge.z.ai/forge/preinstalled-tools
```

- On 2026-11-06 the user confirmed that by default only `cdn-forge.z.ai` is used, and the CDN is no longer chosen by language or time zone. Candidates in the override variable are still tried in the configured order, and a repeated base keeps only its first position.
- The rule does not distinguish `SPARK_ENV` or the release identity. To download from an intranet or another server, set `SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL` before starting the App. It is independent of `SPARK_REMOTE_ASSET_CDN_BASE_URL`: remote assets are split into directories by App version, preinstalled resources by `resourceId`.
- When the variable contains an invalid address (not http or https, for example the protocol is missing), tool descriptions are still taken from the catalog, the target of every tool is `null`, and Main writes an error log; it does not fall back to the official base, to avoid silently switching to the public network when the setting is wrong. This does not mean the tool has been removed from the catalog: the installed version, entries and Python overlay stay unchanged, and the status is shown as `ready` under "no target but an installed version".
- The server directory structure is decided by the release command, see "Resource building and release". The official CDN and an intranet server use the same structure, so the same catalog can download by changing only the base.

### Built-in resource manifest (2026-11-06)

As confirmed by the user, 15 archives are wired in whose size, SHA-256 and CDN reachability have been uploaded and checked. `catalog.json` is built into the App, keeps the identity, platforms, run checks, install path rewrites and digests from the resource descriptions, and only has `archive.path` filled in by the release rule; no remote manifest is downloaded at startup.

| Tool        | macOS arm64                               | macOS x64                               | Windows x64                            |
| ----------- | ----------------------------------------- | --------------------------------------- | -------------------------------------- |
| Python      | `python-3.12.16-20261026-darwin-arm64-r1` | `python-3.12.16-20261026-darwin-x64-r2` | `python-3.12.16-20261026-win32-x64-r2` |
| qpdf        | `qpdf-12.4.2-darwin-arm64-r1`             | `qpdf-12.4.2-darwin-x64-r1`             | `qpdf-12.4.2-win32-x64-r1`             |
| Pandoc      | `pandoc-3.1.12.2-darwin-arm64-r1`         | `pandoc-3.8.1-darwin-x64-r1`            | `pandoc-3.13-win32-x64-r1`             |
| Poppler     | `poppler-26.10.0-darwin-arm64-r2`         | `poppler-26.10.0-darwin-x64-r1`         | `poppler-26.10.0-win32-x64-r1`         |
| LibreOffice | `libreoffice-26.8.1-darwin-arm64-r2`      | `libreoffice-26.8.1-darwin-x64-r2`      | `libreoffice-26.8.1-win32-x64-r3`      |

- Platform selection relies only on the `platforms` the resource has declared. Windows arm64 has only x64 emulation entries for Pandoc and Poppler; this batch has no Linux resources, and no target is inferred for a missing platform.
- Reuse the existing serial preparation, size and SHA-256 verification, run checks and atomic install-record publishing, and add no other install path.
- Ordinary E2E explicitly injects an empty resource manifest for the five tools; resource-type E2E uses its own fixtures. Only the real-CDN acceptance cases use the built-in manifest and the default CDN, so that unrelated tests do not batch-download at startup.
- Checking CDN bytes does not replace per-platform native acceptance or the legal conclusion; the related existing to-dos keep their own status.

Assembly:

- At App startup, Main reads the built-in catalog and, by the current `process.platform` and `process.arch`, picks a resource for each tool; a tool without a resource has target `null`.
- Main builds the download addresses as described in the previous section.
- Main hands the assembly result to the preinstall process. The Host does not receive the catalog and does not wait for this step.
- The built-in catalog keeps the descriptions of the five tools of this phase; a tool without an available resource uses empty `resources`, with no example address or unverified resource identity. "No release resource" in this document does not mean a separate UI tool list.
- Only in builds with the E2E compile switch on, `SPARK_E2E_PREINSTALLED_TOOLS_CATALOG` can override the built-in catalog. A production build ignores this variable even if it inherits it.
- When the catalog itself cannot be read or fails validation, the manifest is unavailable: Main writes an error log, and the tool list handed to the preinstall process is "unavailable" rather than an empty list. Tool ownership is unknown, so the preinstall process does not clean up unowned entries and does not delete any tool directory; the dialog has no tool cards. The next startup where the manifest is available aligns again by the normal rules. An empty list only means the catalog really has no tools.

## Process and state

The preinstall process continues the first-phase design:

- It is a separate resident utilityProcess. Main starts it at App startup, tells it to wrap up on exit, and forwards messages between the windows and it. Main keeps no preinstall state.
- It is not placed in the Host, because the Host is created and destroyed with windows, and local tools do not belong to any workspace. It is also not placed in the scheduler, because the scheduler does not send HTTP, and a download fault must not stop scheduled tasks along with it.
- When it exits unexpectedly after reporting initialization complete, Main starts it again. The new process cleans staging and re-checks the disk, but does not download automatically.
- When it exits before reporting initialization complete (for example a damaged installer makes module loading fail), that counts as a startup failure. Main does not start it again, and pending and later queries and operations all end with errors until the next App start. Restarting immediately would only form an unbounded startup loop. The dialog shows a startup failure notice accordingly, see "UI".
- Only in builds with the E2E compile switch on, `SPARK_E2E_PREINSTALLED_TOOLS_EXIT_BEFORE_INIT=1` makes the preinstall process exit before initialization, to verify the previous item (PT-30, PT-31). A production build ignores this variable even if it inherits it.
- Directory or settings faults during initialization stay inside the process and show as a retryable failed state, and the process does not exit, to avoid repeated restarts.

Inside the process:

```text
Preinstall process (one per release identity)
├─ Settings: auto preinstall, each tool's "Agent uses the preinstalled version"
├─ Preparation queue: serial, one tool at a time
├─ owner[python]       state, in-flight operation, deletion
├─ owner[qpdf] …       same
└─ Entry maintenance: write bin/ by "install record + switch"
        ▲ command {type, toolId}              │ full state {autoInstallEnabled, tools[]}
        └──────────── forwarded by Main ◄──────────┘──► dialog
```

State of each tool:

| Field       | Meaning                                                                                                                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toolId`    | Tool identity                                                                                                                                                                                                                            |
| `target`    | Target resource: `resourceId`, `version`, `archiveSizeBytes`, `installedSizeBytes`; `null` when there is no resource                                                                                                                    |
| `installed` | Installed resource: `resourceId`, `version`, `installedSizeBytes`; `null` when not installed                                                                                                                                             |
| `status`    | `ready`: what is installed is the target, or there is no target but an installed version. `not-installed`: the target is not installed, and an old version may be installed at this point. `preparing`: the target is in the queue or being prepared. `failed`: the most recent preparation failed |
| `phase`     | `queued`, `downloading`, `verifying`, `extracting`, `checking`                                                                                                                                                                           |
| `downloadedBytes` | Bytes downloaded so far in the download phase                                                                                                                         |
| `error`           | `network`, `interrupted`, `disk-space`, `checksum`, `extract`, `runtime`, `unsupported`                                                                               |
| `deletionBlocked` | The most recent deletion was refused because the tool is in use                                                                                                       |
| `agentEnabled`    | That tool's "Agent uses the preinstalled version" switch                                                                                                              |
| `entryOutOfSync`  | The entries are not yet aligned with the saved facts; independent of preparation errors, cleared after a successful alignment                                         |

Commands: `set-auto-install {enabled}`, `set-agent-enabled {toolId, enabled}`, `sync-entries {toolId}`, `prepare {toolId}`, `cancel {toolId}`, `delete {toolId}`. The preload, Main and the preinstall process all validate against the schema; only the main window may send commands.

- Every change pushes the full state. The window subscribes to pushes first and then queries the initial snapshot; after a push arrives, a late initial snapshot is ignored. A command receipt does not overwrite the pushed state.
- Both switches are saved in the existing local settings and written only by the preinstall process: auto preinstall keeps using `preinstalledToolsAutoInstall`; the per-tool switch adds `preinstalledToolsAgentDisabled`, whose content is the list of `toolId`s that are turned off, with the default meaning all are on. Saving goes through the existing settings write queue. After a successful save, the single in-memory switch value is updated at once, then the entries are aligned and the state pushed; an entry IO failure must not restore the old switch value either. When saving fails, the original value is kept and the dialog prompts a retry, without a Toast.

## Preparation

### Queue

- On a real App start with auto preinstall on, tools whose target is not installed are added to the queue in catalog order. The same is done when the user turns auto preinstall on. After the preinstall process crashes and restarts, nothing is queued automatically.
- When the user clicks "Download", "Update" or "Retry", that tool is added to the queue. Repeated requests join the existing in-flight operation and do not download twice.
- The queue runs one tool at a time, so bandwidth and disk are not used up at once and the space check is more accurate.
- "Cancel download" affects only that tool: if it is running it is aborted, if it is in the queue it is removed. Other tools continue.
- Turning auto preinstall off does not cancel queued or running preparation, and affects only later App starts.
- A delete request runs after that tool's in-flight operation ends.

### Install transaction

```text
queued → download (with verification) → unpack → rewrite and re-sign → move into version directory → run check → write install record → write entries
                                                                     ▲ the only release point
Failure or cancel before release: delete this run's version directory and staging; the installed old version is not affected and stays in use
Entry alignment failure after release: keep the record and the version directory, mark entryOutOfSync, and wait for a retry or the next entry maintenance
```

1. **Platform check**: when the current platform is not in `platforms`, report `unsupported` before downloading.
2. **Space check**: read the free space of the file system that holds staging; at least the sum of the archive bytes and the unpacked bytes is needed. ENOSPC in any phase is reported as `disk-space` and is not overwritten by a phase error.
3. **Download**: continues the first-phase download rules.
   - Each preparation creates a new Host network adapter instance and reads the current proxy, noProxy and custom CA. All candidate addresses in the same preparation share this network setting. The next retry reads it again.
   - Candidate addresses are tried in the sorted order. Each candidate writes a new temporary file from zero and recomputes the size, SHA-256 and progress. A failure cleans up and tries the next one; a cancel stops at once.
   - When all candidates fail, the deepest error is reported: a verification failure takes priority over an interruption, and an interruption over a connection failure. The log records each failure separately.
   - A response that ends normally but whose size or digest does not match is `checksum`; a response cut off midway is `interrupted`.
   - No resuming. After a cancel, failure or exit, the next run starts from zero.
4. **Unpack**: stream-unpack the tar.gz. Keep symbolic links and executable permissions. Reject out-of-bounds paths, links that point outside the resource, and unsupported entry types. Fail when the expanded bytes exceed `installedSizeBytes`. An illegal format or path is reported as `extract`.
5. **Required files**: a missing `requiredFiles` entry is reported as `checksum`.
6. **Rewrite and re-sign**:
   - For each file in `rewrite`, replace the placeholder with the absolute path of the final version directory. The `binary` mode keeps the full suffix of every NUL-terminated string, replaces all placeholders in it, then pads the end of the whole segment with 0 bytes up to the original length, and does not insert NUL after the path prefix. When the file has no NUL at its end, the end of the file is the segment boundary. Length is counted in UTF-8 bytes; when the version directory path is longer than the placeholder, report `unsupported` and write both byte counts to the log. The `text` mode replaces directly.
   - The `binary-dir-prefix` mode replaces the placeholder in place with the absolute path of the version directory, pads the original length of the placeholder with `/`, does not move the suffix and writes no 0 bytes. After every placeholder there must be `/`, NUL or the end of the file, otherwise packaging fails. It can only be declared explicitly file by file in the recipe; the converter may not choose it automatically from `has_prefix` or equivalent metadata; when not declared, the original `binary` mode is kept. Windows resources in this phase cannot declare this mode, and packaging fails if one does. The overlong rule and the macOS re-signing rule are the same as for `binary`.
   - On macOS, rewritten Mach-O files are re-signed ad hoc with `codesign --force --sign -`. Files that were not rewritten keep the upstream signature.
   - Resources that declare no `rewrite` skip this step.
7. **Move into the version directory**: rename the content in staging to `versions/<resourceId>`. When there is unrecorded leftover at the target location, do an in-use check first and then delete.
   - On Windows, when rename returns `EPERM`, `EBUSY` or `EACCES`, wait and retry: the wait starts at 50 ms and doubles each time, at most 2 seconds per wait, at most 15 seconds in total counted from the first failure. Each retry writes a warn log with the error code, the attempt number and the time waited so far. A cancel during this stops at once. If it still fails after 15 seconds, report `runtime` with the original error. Other errors and other platforms do not retry.
   - Reason: on Windows, if even one file in a directory is open in another program and was opened without allowing delete, the whole directory cannot be renamed. Security software opens newly written files to scan them for a while after they are written. Measured on 2026-11-05 on a Windows 11 x64 machine with Kingsoft Antivirus armor defense and the Lianfei security module (Defender in passive mode): all four Poppler installs failed at this step with `EPERM`; after unpacking the same archive and waiting 2 seconds before renaming, Poppler failed 3 times out of 5 and qpdf 5 out of 5, and all succeeded after retries, with the longest wait 1594 ms. The 10 immediate renames all succeeded, which shows the hold starts a little after the write finishes, so resources that take longer to unpack are more likely to hit it. There is no direct evidence of which program holds it, or whether it holds files or the directory. See ticket ZCT-2118196504844603392.
8. **Run check**: run each check by the entry definition. The target, arguments and environment are exactly the same as the entry, and `${CHECK_TEMP_*}` points to this check's temporary directory. The merged stdout and stderr must contain `expectedOutput`. A timeout, a non-zero exit or a mismatched output is reported as `runtime`, including for resources that run through system emulation. A cancel and a timeout must both end the whole process tree: on macOS and Linux the check starts in its own process group, and on timeout or cancel the whole process group is ended, because after the entry `exec`s into the target, ending only the direct child would leave descendants the target spawned (for example `soffice.bin` of LibreOffice on Linux); on Windows the entry is a shim, and after the shim is ended, its job object ends the target and its descendants (see [Windows entry shim](windows-entry-shim.md#run-check)). The call returns only after stdout and stderr are closed, and cleanup follows. Descendants that deliberately leave the process group are out of scope. The failure log records the resource's `binaryArch` and the host architecture `hostArch`, to help troubleshooting from exported logs; it does not infer from these failures whether emulation is supported, and does not distinguish errors by tool.
   - `timeoutMs` must allow for the system's first security check of new files. On first load of newly written programs and libraries, macOS checks them one by one, and during this the process stalls in the dyld library-mapping stage with no output. Measured on 2026-10-30 on macOS 26.5.2 (arm64): Poppler's `pdftoppm -v` takes about 21 to 24 seconds the first time and 0.02 seconds the next; the Python import check takes about 45 to 63 seconds the first time and about 1.8 seconds the next. The check result is cached per file and stays valid after the directory is renamed.
   - On Windows, Microsoft Defender real-time protection scans the whole file first when a newly written large program runs for the first time, and the process does not start meanwhile. Measured on 2026-11-03 on Windows 11 (x64, Defender default settings): the run check of Pandoc's `pandoc.exe` (about 240 MB) sometimes takes about 0.24 seconds and sometimes 9.2 to 10.04 seconds; the matching scans in the Defender log took 8593 to 11328 ms, and their end time matches the check end time. The original 10-second limit therefore failed now and then. When scanning is skipped, and whether a scan result stays valid after a rename, has not been confirmed.
   - The check runs in the final version directory, so after the check passes, the first call through the entry no longer waits for a system check. No separate warm-up is done.
9. **Release**: first write the install record with "temp file + rename", with the same rename retry rule as step 7. The install record is the only release point. Then a shared function aligns that tool's entries in full by the install record and the saved switch; entries are withdrawn when off and written when on. A failed entry alignment only marks `entryOutOfSync` and does not revoke the published install.
10. **Wrap-up**: delete staging. A wrap-up failure after release does not revoke the published install.

Mapping of phases to the UI: step 3 is `downloading`, digest verification is `verifying`, steps 4 to 7 are `extracting`, and step 8 is `checking`.

Install record fields: `schemaVersion`, `toolId`, `resourceId`, `version`, `platform`, `arch`, `installationDir`, `installedSizeBytes`, `requiredFiles`, `entries` (the entry definitions from the resource manifest, with placeholders replaced when the entries are written), `installedAt`. Of these, `installedSizeBytes`, `requiredFiles` and `entries` are copied from the resource manifest at release time, so the old version can still be checked and used after an App upgrade. On reading, the schema is checked strictly, and it is verified that `installationDir` is `versions/<resourceId>` and that every `requiredFiles` item in the record exists.

### Order of cancel and release

Continues the first-phase rules:

- There is no asynchronous wait between the last cancel check and admitting the release.
- An admitted release is not revoked midway. A cancel that overlaps with it is ordered after its result: if the write succeeds the tool stays ready; if the write fails, the real failure is reported and cleaned up.
- When a cancel arrives before the release is admitted, the operation is aborted; the not-installed state is pushed only after cleanup is done and the old operation is released, so that an immediate retry does not join the cancelled old operation.
- Progress, error or completion messages arriving late from an old operation do not overwrite the new operation's state.

## Upgrade

Until the new version is ready, the Agent keeps using the installed old version.

```text
Old App: python record = r1, entry forge-python → r1
New App: python's target in the catalog = r2, other tools' targets unchanged
  Other tools: record = target → do nothing, entries stay available
  python: record r1 ≠ target r2 → status = not-installed, installed = r1
     auto preinstall on → queue preparation of r2; off → wait for the user to click "Update"
     During preparation: the entry still points to r1, and the Agent keeps using it
     r2 published: atomically replace the install record → rewrite forge-python to point to r2
     Next real App start: delete r1's version directory (kept until later if a process is using it)
```

- When preparing the new version fails, the old version stays usable, and the card shows both the failure reason and the version currently in use.
- The old version used during an upgrade has not passed the acceptance of the new App's plugins. If a new plugin depends on a feature of the new version, the call fails, and the plugin's fallback handles it: LibreOffice reruns once with the system version, and Python is handled per the [Python spec](python.md#when-something-goes-wrong).
- This item replaces decision #12 of 01.

## Entry

### Injection

- When the desktop Local Host starts the local Agent, it puts `<release root>/bin` at the very front of the Agent PATH and injects `SPARK_PREINSTALLED_TOOLS_AVAILABLE=1`. The path is computed from the data root and the release identity by a fixed rule, does not depend on the catalog, and does not wait for the preinstall process.
- The local desktop always injects it. When the current platform has no resource, plugins may still point to "Help → Preinstalled tools", and the dialog shows "This tool is not available in the current version".
- Remote workspaces (SSH, WSL, Docker), the Web server and the standalone CLI do not inject. At the spawn boundary, Agent process management takes only the value given by the executing Host, and does not inherit the same-name value from the shell or deployment commands.
- For Agent-side details see [Agent-side entry](../../apps/spark-cli/docs/design/v2/preinstalled-document-tools.md).

### Entry files

- When alignment succeeds, an entry exists if and only if the tool's install record passes verification and the "Agent uses the preinstalled version" switch is on. A temporary difference caused by an IO failure is expressed explicitly by `entryOutOfSync`, and the derived result is not treated as a second copy of the switch fact.
- The entry content is generated from the entry definition in the install record, and the target uses an absolute path.
- POSIX: an sh script that sets `env`, then runs the target with `exec`, appends `args`, and then passes the caller's arguments.
- Windows: each entry is a shim executable `<name>.exe` plus a config `<name>.shim`. The shim reads the config, sets the environment, starts the target and returns the target's exit code. Every caller (Git Bash, PowerShell, cmd, Python list arguments, Node `execFile`, MCP's cross-spawn) finds it as a plain executable. There is no sh entry and no `.cmd`. For the config format, shim behavior, and the write and withdraw order, see [Windows entry shim](windows-entry-shim.md).
- Every entry file is written with "temp file + rename". On Windows a running `.exe` cannot be overwritten, so withdrawing and replacing first rename it away, see [Windows entry shim](windows-entry-shim.md#bin-directory-and-entry-maintenance).

### Maintenance

| Event                      | Entry operation                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Preinstall process initializes | Rebuild in full from each tool's "install record + switch": write the entries that should exist, delete extra files. A tool whose record cannot be verified keeps no entry |
| New version published      | Write the install record first, then align the entries in full by the saved switch (write when on, withdraw when off)        |
| A tool's switch turned off | Delete that tool's entries after saving the setting                                                                          |
| A tool's switch turned on  | After saving the setting, write the entries if there is a valid record                                                       |
| Delete                     | Delete the entries first, then do the rest (see "Deletion and cleanup")                                                      |

- Publishing, switches, initialization and retries share one function that aligns a single tool's entries in full by "install record + saved switch"; setting and clearing the failure mark are both done in that function, and no different copies of the switch are kept per event.
- When writing or deleting an entry fails, the install record or the switch setting is not rolled back. The preinstall process marks the tool `entryOutOfSync` and pushes the full state, and does not reuse the preparation failure `error`.
- The card shows "The switch was saved but has not taken effect yet. Please retry.", with a separate "Retry" button next to it that does not replace the existing download, update or delete buttons; the English and Chinese copy goes into the internationalization resources, and the term "entry" is not exposed to the user. The log records the tool, the direction of the failure and the IO error.
- The retry command `sync-entries {toolId}` only rebuilds that tool's entries from the install record and the saved switch, does not download and does not change settings. After that, any successful entry maintenance clears the mark; there is no timed automatic retry, and a later publish, upgrade or initialization that recovers naturally must also use the saved values.
- When withdrawing the entries as the first step of deletion fails, the deletion is aborted, the install record and the version directory are kept, and the same prompt is shown. The success path, the in-use check, and the order of publishing and version reclaiming are unchanged.

Write-order guarantee: after a crash at any step, the worst result is a missing entry, never an entry that points to a deleted program. The next initialization rebuilds it. This is guaranteed by the write order and does not depend on wait times.

### Scope of effect

- Every Bash command opens a new shell and looks programs up on PATH again. So adding or removing an entry takes effect from the Agent's next command, in already open sessions too, and the Agent does not need a restart.
- A command that is already running is not affected. If one command calls the same program several times, the shell may have cached the old path; when the entry is deleted midway, that call fails and the next command is back to normal.
- Covered: the Agent's Bash and background Bash, hooks, MCP stdio services started by the Agent (they inherit the Agent environment, except when the MCP config sets PATH itself), and the child processes they start, for example the `pdftoppm` called by pdf2image.
- Not covered: the App's terminal panel, remote workspaces, the Web server, the standalone CLI.

### Known risks, need real measurement

- The login profile of Windows Git Bash changes the PATH order (measured). The CLI restores `<bin>` to the very front in the snapshot and in the fallback path, see [Agent-side entry](../../apps/spark-cli/docs/design/v2/preinstalled-document-tools.md).
- On other shells, when creating the Bash snapshot fails, the command falls back to `-c -l`, and rc files may change the order (inference).
- The old Windows `.cmd` entry had two problems on a real machine: callers that do not go through a shell cannot find the entry; and when the entry is deleted while running, the caller gets exit code 1. With the user's confirmation it was switched to a shim; for the reasons and measurements see [Windows entry shim](windows-entry-shim.md#why-the-change). The shim's argument pass-through, exit code, withdrawal and process-tree ending are verified on a real Windows machine by that document's acceptance table.

## Deletion and cleanup

### Deletion

```text
User deletes a tool (after confirming in the dialog)
 1. Delete that tool's entries in bin/               → new calls use the system version
 2. Check process use: this user's processes whose program path is inside the version directory
    ├─ in use or cannot be confirmed → restore the entries; state unchanged, the card says "in use by the Agent"
    └─ not in use → 3. delete the install record → 4. delete the version directory
```

- Deletion acts on this one tool only and reclaims the directories of all its versions. Deletion does not change the two switches.
- Preparation, deletion and cleanup of the same tool are executed serially by that tool's owner. The App runs as a single instance and each release identity has only one preinstall process, so no lock or marker on disk is needed.
- The in-use check continues the first-phase probes: macOS checks mappings with `lsof`, Linux reads `/proc/<pid>/exe`, and Windows reads the process's executable path. A probe timeout or failure counts as "cannot be confirmed" and cannot be used to allow deletion.
  - Windows exception: system processes and elevated processes have unreadable paths (for example the input method `ctfmon`), and such processes are resident, so they cannot all count as "cannot be confirmed", or the tool could never be deleted. In that case the process name is compared: the same name as a file in the version directory (case-insensitive) counts as in use; otherwise it does not. Remaining risk: processes whose path cannot be read and whose program was renamed are not covered.
  - Linux exception: non-dumpable processes of this user, such as ssh-agent, are refused when reading `exe` (EACCES). In that case argv[0] of `/proc/<pid>/cmdline` is read instead: if it is an absolute path and its real path falls inside the version directory, it counts as in use; otherwise it does not. The entry `exec`s the target with an absolute path, so the argv[0] of a program started through the entry is always inside the version directory. Other failures reading `exe` still count as "cannot be confirmed".
- Remaining risk: a call has already found the entry and has not yet started the real program when step 2 runs. That call reports "file not found", and the next command uses the system version. The LibreOffice unified entry's "rerun once with the system version after a failure" catches this case.
- Crash midway: a crash before the install record is deleted leaves the tool usable and the next initialization rebuilds the entries; a crash after the install record is deleted leaves a directory that startup cleanup deletes.

### Startup cleanup

- Every initialization empties each tool's staging.
- On a real App start (a preinstall process crash restart does not count), the same rule runs for each tool: keep only the version directory the install record points to; other directories get an in-use check first and are then deleted, and are kept until later if in use. This rule covers old versions after an upgrade, leftovers of a deletion interrupted midway, and leftovers of an interrupted install.
- Tools not in the current catalog: withdraw their entries, then delete all their directories by the same rule. This judgment is made only when the manifest is available; an invalid download base only makes the target `null` and does not count as leaving the catalog; when the manifest is unavailable, this cleanup is not done.
- "Clear all data" does not delete preinstalled resources. The storage page of the resource manager lists them in a separate category and offers no cleanup for them.

## Plugin calling rules

Plugins change only how they call tools and the guidance when a tool is missing, and do not replace dependencies. For each tool's way of writing it, see its own spec.

- **Tools with a preemptive entry**: plugins keep using the original command names. When a command is not found, handle it by "Guidance when a tool is unavailable" below.
- **Python**: both running scripts and installing packages use `"$(command -v forge-python || command -v python3)"`. PowerShell scripts look for `forge-python` first, then use the existing Python selection logic. The engineering gate forbids bare `python` or `python3` calls in skills. See the [Python spec](python.md#plugin-calling-rules).
- **LibreOffice**: keeps being called through the unified plugin entry. See the [LibreOffice spec](libreoffice.md#unified-plugin-entry).
- **Guidance when a tool is unavailable** (the same for all five tools; for Poppler this includes the case where pdf2image reports that Poppler cannot be found):
  - When `SPARK_PREINSTALLED_TOOLS_AVAILABLE` is present, stop first and install nothing. Say "The preinstalled version is not ready or has been turned off; check it in Help → Preinstalled tools", and then the user chooses: wait for the preparation (or turn the switch on), or continue the plugin's original way, for example have the Agent install per setup.md or the dependency notes, or use an alternative the plugin already has.
  - When the variable is absent, keep the plugin's original install guidance.
  - The Agent only knows whether "the preinstalled version can be used", and does not distinguish "not installed yet" from "switch turned off". The exact state is checked in the dialog.
- No change to the system prompt, no change to the App ↔ Agent protocol, no new Agent tools. Tasks are not paused, resumed or resent automatically. When the tool is ready, the user tells the Agent to continue.

## UI

The entry point and layout continue the first phase:

- In the help menu at the top right, "Preinstalled tools" comes after "Resource manager". The macOS native menu bar gets no new entry.
- No proactive prompts: neither the start of preparation nor a preparation failure shows a Toast; the help menu item shows no state or badge.
- A modal dialog inside the main window, from top to bottom: the title "Preinstalled tools" and the note "These tools are installed on this machine and used by document tasks."; a notice when a remote workspace is currently open; the "Auto preinstall" switch; a divider; one card per tool, in the same order as the catalog.
- Every time the dialog opens it reads the full state once, and during the read the card area shows "Reading…". When the read ends with an error and no state push has been received yet, the read ends and the card area shows the warning "Preinstalled tools could not start. Restart Spark and try again; if it still fails, report the problem through "Help → Export logs"." At this point there are no tool cards, the "Auto preinstall" switch is unavailable, and no re-read button is offered: the preinstall process does not recover before the next App start (see "Process and state"). When a state push arrives afterwards, it is shown as pushed.
- The dialog follows the colors, state mapping, themes, internationalization and keyboard rules of [DESIGN.md](../../DESIGN.md).

Each card, from top to bottom:

1. The tool name and a status label.
2. A purpose note, one sentence of copy per tool.
3. The info row and a progress bar (while preparing).
4. The "Agent uses the preinstalled version" switch, with the description "When off, the Agent uses the {name} already on this computer."
5. The action buttons at the bottom right.

Card display (`{current}` is the installed version, `{version}` is the target version):

| Case                                  | Status label            | Info row                                                                                                             | Buttons          |
| ------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------- |
| No target, not installed              | Not installed (neutral) | This tool is not available in the current version.                                                                   | none             |
| No target, installed                  | Ready (success)         | This tool is not available in the current version. Using version {current}                                           | Delete           |
| Not installed                         | Not installed (neutral) | Needs a download of about X MB, about Y GB after install                                                             | Download         |
| Old version, new version not installed | Update available (neutral) | Using version {current}. The new version {version} needs a download of about X MB, about Y GB after install       | Update, Delete   |
| Queued                                | Preparing (in progress) | Waiting for other tools to finish preparing…                                                                         | Cancel download  |
| Downloading                           | Preparing (in progress) | A progress bar, plus "Downloading downloaded / total MB"                                                             | Cancel download  |
| Verifying, unpacking, checking        | Preparing (in progress) | A scrolling progress bar without a percentage, plus "Verifying files…", "Unpacking…" or "Checking that it can run…"  | Cancel download  |
| Ready                                 | Ready (success)         | Version {version} · uses Y GB                                                                                        | Delete           |
| Preparation failed                    | Preparation failed (failure) | One sentence with the failure reason                                                                            | Retry            |

- With an old version, the info row of preparing and failed states gets "Using version {current}" appended at the end, and a failed state also gets a "Delete" button.
- "Update available" is only label copy; the state is still `not-installed`: the Agent is using the old version, so the card must not show "Not installed".
- X, Y and the version numbers come from the resource manifest and the install record.

The failure reason copy continues the first phase:

| Reason        | Copy                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------ |
| `network`     | Cannot connect to the download server. Check the network or proxy settings.                |
| `interrupted` | The download was interrupted. Please retry.                                                |
| `disk-space`  | Not enough disk space, about Z GB of free space is needed. (Z is the archive plus the expanded bytes) |
| `checksum`    | The downloaded file is damaged. Please retry.                                              |
| `extract`     | Unpacking failed. Please retry.                                                       |
| `runtime`     | The tool cannot run on this computer. Report the problem through "Help → Export logs". |
| `unsupported` | The current system is not supported yet.                                              |

Deletion:

- The confirmation dialog title is "Delete {name}?", and the body is "This will free about Y GB of disk space."
- When auto preinstall is on, append "While auto preinstall is on, Spark downloads it again at the next start."
- A tool can append one sentence of its own deletion note, for example for Python: "Python packages the Agent installed will also be deleted."
- The buttons are "Cancel" and "Delete" (danger style).
- When the tool is in use, the card shows the warning "{name} is being used by the Agent. Please try again later."

All copy goes into the internationalization resources, and the English is translated with the same meaning. Each tool's purpose note and deletion note use keys distinguished by `toolId`.

## Resource building and release

- The packaging tools live in `scripts/preinstalled-tools/`: `common/` holds shared capabilities (archives, digests, release manifest, binary structure checks, license and source summary, build prefix scan); each tool has one directory holding its converter and recipe.
- The recipe pins all inputs: the URL and SHA-256 of upstream files, and signatures when available. The converter first produces a resource description without a download address; the release command adds `archive.path` and generates the catalog entry.
- `archive.path` is fixed as `<toolId>/<resourceId>/<resourceId>.tar.gz`, generated by the release command from the resource identity, and hand-written values are not accepted. On upload, the archive is placed at this path under each base.
- A path is not modified after upload. Old `resourceId`s are not deleted, so App versions that still use an old catalog can download them. Any change to the archive content must use a new `resourceId`.
- `runtimeChecks` are written in the resource description and the catalog, not in the archive. When only `runtimeChecks` change (for example a timeout), the archive bytes and the CDN path stay the same and the `resourceId` is not changed; rerun the converter, check that the archive's size and SHA-256 match the original values, and regenerate the catalog entry.
- The shared conda conversion layer reads both the old `info/has_prefix` and the new `prefix_placeholder` / `file_mode` of `info/paths.json`. When both kinds of metadata exist, they must agree; after trimming, `rewrite` is generated only for the files actually kept, and no declaration may remain that points to deleted pkgconfig, header files and the like.
- When the recipe inside a conda package has only an HTTP source address, the input recipe can add HTTPS assets explicitly with `sourceArchives` (file name, URL, size, SHA-256). Only an HTTP → HTTPS equivalent with the same host/path/query as the original address is accepted, the digest must match the original recipe, and the size and digest must be checked by actually downloading or reading the cache; addresses are not guessed automatically and arbitrary source swaps are not allowed. The original HTTP address is kept in the artifact's source proof or verification log, and `SOURCES.json` writes the verified HTTPS address.
- For conda licenses, `info/licenses/` inside the package comes first; when a package puts licenses in a payload path such as `share/licenses/`, the recipe lists the relative paths explicitly. When complete license text is missing, it can only be filled in with an explicit supplementary input of a fixed official URL, size and SHA-256; the license of the build recipe itself cannot pass for the library's license, and a missing license still refuses the build. This does not replace the legal review.
- Checks that must pass at packaging time; if any one fails, nothing is produced:
  - The resource root's identity file `forge-tool-resource.json` matches the recipe. At run time only the SHA-256 in the catalog is relied on, and this file is no longer read.
  - The minimum system version of every Mach-O is not above 13.0 (the lowest macOS version the desktop supports).
  - The GLIBC required by every ELF is not above 2.28.
  - The architecture of every PE matches `binaryArch`. Exception: the recipe can declare upstream data files that will not be loaded or executed (for example launcher templates) as architecture exceptions, each with the exact relative path, SHA-256, source and purpose, and no wildcards.
    - The file must be byte-for-byte the same as the file from the verified source (official signature or a digest pinned by the recipe). When an upstream upgrade changes the digest, packaging fails, and the recipe can be updated only after a new review.
    - Only the architecture consistency check is exempted; other packaging checks run as usual.
    - Entry targets, run-check targets, `rewrite` targets, and dependency libraries reachable from entry targets through the import table cannot be declared as exceptions. The import table cannot cover dynamically loaded components, and the other runtime uses are still checked by declaration and review.
    - When a declared path does not exist, the digest does not match, or the file would pass the architecture check anyway and needs no exception, packaging fails.
  - No paths of this packaging environment appear in the resource (staging, temporary directory, cache directory, the user's home directory and user name).
  - Known relocation placeholders (for example conda's prefix placeholder) may appear only in files that declare `rewrite`.
  - Upstream build paths: the recipe can declare diagnostic build path prefixes inside upstream binaries and state the source. Only files that are byte-for-byte the same as the upstream file from the verified source (official signature or a digest pinned by the recipe) may contain these prefixes; files generated or added at packaging time may not contain any undeclared absolute build path. The upstream path exemption does not apply to generated or added files such as the resource view, `fonts.conf`, `pyvenv.cfg`, `constraints.txt` and `LICENSES/`. Paths of this packaging environment and undeclared relocation placeholders are always rejected and are not affected by the exemption.
  - Python bytecode (`.pyc`) is the only generated file that may inherit the upstream path exemption, and it must meet all of these:
    - The matching `.py` comes from a verified source (official signature or a digest pinned by the recipe), and the file is unchanged.
    - Recompiling independently with the interpreter bundled in the resource, fixed compile parameters (`unchecked-hash`, strip the packaging prefix and the optimization level) and `PYTHONHASHSEED=0` gives a result byte-for-byte the same as this pyc.
    - Every upstream path prefix that appears in the pyc is declared in the recipe and also appears in the matching `.py`.
    - This proof is done only for generated pyc files that contain a declared upstream prefix and need to inherit the exemption; a pyc that contains no build path goes through the normal scan. When the recompile result differs, packaging fails and the log lists the specific files, and it does not fall back to allowing it directly.
    - Paths of this packaging environment and placeholders without a declared `rewrite` are still always rejected in a pyc; other generated files cannot use this exception. The check is placed in the shared layer by the `.pyc` file format, does not branch by tool name, and adds no general "derived file" framework.
  - Run time does not depend on build paths. This is proved by the run check and the acceptance of install paths with spaces and Chinese characters, not by a static scan.
  - The root has `LICENSES/` (license texts and NOTICE of all components) and `SOURCES.json` (the upstream source address and SHA-256 of each component).
  - All `requiredFiles` exist; the order, permissions and times of archive entries are fixed, so repeated builds give the same result. For resources that need Windows signing, this item applies to the unsigned intermediate archive, see "Windows signing".
- Source tarballs of GPL components are uploaded to the CDN archive together with the resource.
- Before a resource enters the official catalog, the conclusion of the [legal review](../issues/preinstalled-tools/01-license-review.md) must be obtained. Development and testing use a local loopback resource server and are not blocked by this to-do.
- The version of each tool is fixed by us and written into the recipe after the plugin acceptance passes. Upgrading any one item must use a new `resourceId` and be accepted again. Platforms can use different versions, and the differences are recorded in the recipe.
- This phase does not compile any resource ourselves. The Windows entry shim is the App's own code and is not a resource.

### Windows signing

In enforcement mode, Smart App Control (SAC) on Windows 11 blocks exe, dll and pyd files that have no trusted signature and no cloud reputation. PE files in the resource that come from upstream but are unsigned are signed with the App's code-signing certificate. Signing does not change what the program does.

**Scope**: the recipe of each Windows resource declares it with `windowsSigning`.

| Value   | Meaning                                              | Used in this phase                                                                              |
| ------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `forge` | The signing step signs the PE files in the resource  | Python, qpdf, Poppler                                                                           |
| `none`  | Not signed. `reason` must be written, and files are kept as they are at build time | Pandoc (the official program is signed); LibreOffice (the unsigned files are not loaded by document conversion) |

A Windows recipe without `windowsSigning` fails to build.

**Which files are signed** (`forge`):

- Files whose first two bytes are `MZ` and that have no valid Authenticode signature. The basis is the file content, not the extension.
- Files that already have a valid signature keep the original signature and are not re-signed, for example Microsoft's VC++ runtime and files signed by the Python Software Foundation.
- Non-PE files are not sent to the signing tool. CI once handed non-PE files to the signing tool, the SafeNet token went into a bad state, and all later signing in the same job failed.
- The recipe can exclude files with `windowsSigning.exclude`. Each item gives the exact relative path and the reason, and no wildcards are allowed. It is used only for template files that are copied and have content appended at run time, such as pip's launcher templates. Appended content invalidates the signature, and a program with an invalid signature is more likely to be blocked than an unsigned one. When a declared path does not exist, is not a PE or already has a valid signature, the signing step fails. Whether something is such a template is checked when the recipe is reviewed.
- `rewrite` of a Windows resource cannot point to a PE file. Rewriting at install time would break the signature, so packaging fails.

**Flow**:

```text
recipe ──► converter (any Windows build machine)
             │  runs all packaging checks
             ▼
           unsigned intermediate archive + intermediate resource description
             │  built twice, byte-for-byte the same
             ▼
           signing step (CI's Windows signing runner, the certificate exists only here)
             │  1. unpack the intermediate archive
             │  2. call scripts/sign-windows.ps1 for each file
             │  3. post-signing verification
             │  4. repack with fixed entry order, permissions and times
             ▼
           final archive + final resource description ──► release command ──► catalog entry
```

- The intermediate archive and the final archive use the same `resourceId`. Only the final archive is uploaded; the intermediate archive is not.
- Signing calls `scripts/sign-windows.ps1`. The signing rules, retries and timestamp fallback are the same as for the App installer.
- Signing carries a timestamp, so the result differs every time. The final archive is not required to be byte-for-byte the same across repeated builds; reproducibility is guaranteed by the intermediate archive and the verification below.

**Post-signing verification**; if any one fails, nothing is produced:

- For every signed file, the `Get-AuthenticodeSignature` status is `Valid` and it carries a timestamp.
- All signed files in the same resource have the same signing certificate thumbprint. If the timestamp fallback rule switched certificates, it fails here.
- After the signature is removed, every signed file is byte-for-byte the same as the original in the intermediate archive. Signing may only append the certificate table and modify the checksum in the PE header and the certificate table directory entry.
- Other files and directories are byte-for-byte the same as in the intermediate archive. `requiredFiles`, `entries`, `rewrite` and `runtimeChecks` are unchanged.
- Except for the files in `exclude`, the resource has no more PE files without a valid signature.

**Build record**: `provenance.windowsSigning` of the final resource description records:

- the size and SHA-256 of the intermediate archive;
- the thumbprint of the signing certificate;
- the signed files, the files that kept their original signature and the excluded files, each sorted by path.

**Release**: for a Windows resource with `windowsSigning` set to `forge`, when the resource description has no `provenance.windowsSigning`, the release command refuses to generate the catalog entry.

**Install**: the preinstall process only checks the SHA-256 in the catalog and does not check the Authenticode signature. Installation does not rewrite PE files, so the signature stays valid on the user's computer.

**Problems signing cannot solve**:

- Enterprise AppLocker or WDAC policies. However, the preinstalled tools and the App are signed with the same certificate, so when an enterprise allows the App by publisher, the preinstalled tools are allowed along with it.
- Quarantine or prompts from third-party security software.
- The time Defender takes to scan new files.
- The Python overlay: packages the Agent later installs with pip, and the command launchers pip generates, are unsigned. They may be blocked in SAC enforcement mode.

## Security and isolation

- The catalog is built into the App, and no manifest is downloaded at run time. Downloaded content is judged by SHA-256.
- Neither install nor run needs administrator rights, nothing is written to system install directories, the system PATH is not modified, no fonts are installed into system font directories, and the user's office software configuration is not modified.
- The production, preview and development builds each use their own release root and do not share in-flight operations.
- Preemptive entries affect only the Agent and its child processes, not the user's own terminal. The user can turn off "Agent uses the preinstalled version" per tool.
- Preinstalling is not deployed to SSH, WSL, Docker or the standalone CLI. Web and mobile get no new management entry; when mobile controls a local task, it still uses the local execution environment.

## Testing and acceptance

### Main acceptance surface

- Desktop E2E is the main external surface: preparation is triggered from the help menu and from a real App start, and the UI, download requests, directories, entries and Agent command results are observed. Tests operate only through public entry points and do not modify the store or private state directly.
- Download faults, slow responses and concurrent requests use the existing controlled HTTP resource server. Small test resources only prove state and interaction; platform compatibility, permissions, fonts, conversion and formula recalculation must use real resources.
- No new App business unit tests. For behavior changes in engineering tools, add a regression test first and then change the implementation.

### Required scenarios

The following is the acceptance checklist to be implemented, and does not mean automation already covers it.

| ID    | Preconditions and operation                                                                   | What must be observed                                                                                          |
| ----- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| PT-01 | Clean directory, default settings, start the App                                              | Prepare one by one in catalog order, with only one tool downloading at a time; the main UI and chat are usable; no prompt appears |
| PT-02 | All ready, restart and switch workspace                                                       | No download; entries kept; different workspaces use the same resource                                          |
| PT-03 | Auto preinstall off, not installed, restart                                                   | No automatic download; the switch stays; manual download works and does not change the switch                  |
| PT-04 | Turn off auto preinstall during a download                                                    | Current and queued preparation continue; nothing is queued automatically at the next start                     |
| PT-05 | Click cancel during one tool's download, then retry                                           | Only that tool stops; no half-finished product is published; the queue continues with the next; retry downloads again |
| PT-06 | Quit the App during a download, then start it                                                 | An unfinished resource does not count as ready; staging is empty; the switch decides whether to download again |
| PT-07 | Click download or retry repeatedly while preparing                                            | Only one actual preparation                                                                                    |
| PT-08 | Retry right after a cancel, old messages arrive late                                          | Old progress, error or completion messages do not overwrite the new operation                                  |
| PT-09 | Network down, disconnect, out of disk space, wrong digest, illegal archive, missing required file, platform mismatch, run check failure | The matching failure copy and retry; no half-finished entry; an installed old version is not affected |
| PT-10 | Proxy and custom CA; the main CDN is unreachable                                              | The existing network settings are used; the fallback is used after the main candidate fails; the configuration is not bypassed |
| PT-11 | Open the help menu and the dialog, close and reopen                                           | The entry is in the right place and the menu item has no badge; one card per tool; closing the dialog does not interrupt preparation |
| PT-12 | Chinese and English, light and dark themes, small window, keyboard use                        | All switches, progress, errors and buttons are clear and usable                                                |
| PT-13 | A session already has a Bash snapshot, then the tool becomes ready                            | The original session's next command uses the preinstalled version, with no restart                             |
| PT-14 | Turn off a tool's "Agent uses the preinstalled version", then on again                        | After off, the next command uses the system version and the result of `command -v` agrees, other tools are not affected; after on, it recovers |
| PT-15 | Preinstall not ready, and the system has none either                                          | The plugin says the preinstalled version is not ready or has been turned off, points to the dialog, and the user chooses; no automatic install; the same for all five tools |
| PT-16 | Preinstall not ready, and the system has one                                                  | The system version is used                                                                                     |
| PT-17 | The new App changes only one tool's `resourceId`                                              | Only this tool downloads; the old version stays usable during preparation; switch after publishing; delete the old version at the next start; no download for other tools |
| PT-18 | Delete an idle tool; delete a tool that is being called                                       | When idle, entries are withdrawn first, the record and directory are deleted, and switches are unchanged; when in use, entries are restored and the in-use notice is shown |
| PT-19 | A remote workspace is selected; mobile controls a local task                                  | The dialog shows the remote notice and manages the local machine; the remote Agent has no entry directory and variables |
| PT-20 | Production and preview builds run at the same time and each prepare                           | Each has an independent directory and they do not overwrite each other                                         |
| PT-21 | Clear all data; open the storage page                                                         | Preinstalled resources are kept; the storage page lists them separately and offers no cleanup                  |
| PT-22 | The preinstall process crashes during download or unpacking                                   | Main starts it again; no half-finished product is published; no automatic re-download; can be retried          |
| PT-23 | Run an entry command inside an MCP stdio service and a hook                                   | The entry is found; after the switch is turned off it is not found                                             |
| PT-24 | The catalog is empty, or the current platform has no resource                                 | The card shows "This tool is not available in the current version."; no download request                       |
| PT-25 | Reading the directory or settings fails at initialization                                     | A retryable failed state is shown; chat is not affected; the process does not restart repeatedly               |
| PT-26 | Various callers on Windows call entries through the shim; withdraw an entry that is running   | Manual verification, see [Windows entry shim](windows-entry-shim.md#acceptance)                                      |
| PT-27 | After tools are installed, set `SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL` wrongly and start      | All five cards have no target; installed versions, entries and the Python overlay are kept; an error log; no download request |
| PT-28 | After tools are installed, the catalog cannot be read or fails validation, then start         | Error log; entries and tool directories are kept; normal alignment recovers at the next start where the manifest is available |
| PT-29 | The run-check target spawns descendants, and the check times out or is cancelled              | When the check returns, the target and its descendants have all ended; the check directory is cleaned; `runtime` or cancel is reported |
| PT-30 | The preinstall process exits before reporting initialization complete (for example a damaged process file) | Main starts it only once and does not restart in a loop; the state query ends with an error and does not hang; chat is not affected |
| PT-31 | After PT-30, open the dialog, close and reopen                                                | The startup failure notice is shown and does not stay on "Reading…"; no cards, the "Auto preinstall" switch is unavailable |

Each tool's spec has its own acceptance for document results, fonts and platform specifics.

### Maintenance of existing candidates

The following desktop E2E candidates pending review are rewritten to the new contract first, and then the implementation is changed: `conversation-session-preinstalled-tools-{env,tracer,controls,faults,delete,release-isolation,clear-data,empty-catalog,startup,real-loopback,remote-context}`. `env` is changed to assert the entry directory and the PATH order; `delete` no longer depends on the call marker; the state assertions of all candidates are changed to read by `toolId`. The [case catalog](../conversation-session-case-catalog.md) and the coverage matrix are updated in step. The candidates still move forward under the [E2E case lifecycle](../../.agents/skills/e2e-case-lifecycle/SKILL.md) and are not promoted without manual review.

The fixtures of all candidates point the base address at a local server through `SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL`, and the catalog writes only `archive.path`. This variable is read at App startup and does not change within one case. So primary and fallback candidates are expressed with two local bases; the proxy and private CA scenario needs a domain name that can be reached only through the proxy as the base, and it lives separately in the `conversation-session-preinstalled-tools-proxy` candidate and does not share one startup with `faults`.

### Engineering tests

- Shared packaging checks: the Mach-O minimum system version, GLIBC, PE architecture, build paths and relocation placeholders, and license and source files each have a failing case first. The upstream path exemption is checked by the recipe's prefix, the verified source and byte-for-byte consistency of the original file; writing an upstream path into a file generated at packaging time, or writing a path of this packaging environment into any file, must both be rejected. The pinned-digest check of a source can be used to diagnose paths and architecture templates, and the two share the same original-file source and digest facts.
- PE architecture exceptions are checked item by item for exact path, digest, source and purpose; targets that may not be exempted, digest mismatches, missing paths and files that need no exception each have a failing case. The PE check cannot be skipped by extension or for non-Windows platforms as a whole.
- The `.pyc` upstream path exception covers failing cases: a prefix that does not appear in the source, a changed source, bytes that differ because of different compile parameters, a pyc containing this packaging's path, and other generated files containing upstream paths. It cannot be let through by a pyc header, a hand-written digest or a boolean flag alone.
- Catalog schema: duplicate `toolId`, several resources on the same platform, duplicate entry names, an entry target not in the required files, an unsafe `archive.path`, and full addresses or regional grouping are all rejected. Download addresses are generated in base order, and path segments are URL-encoded.
- CLI: an entry created after the Bash snapshot is built is found by the next command; after the entry is deleted it returns to the system program; the PATH order stays unchanged after the snapshot.
- Plugin gate: no bare `python` or `python3` calls in skills; the unified entries and profiles in the four document plugins are byte-for-byte the same.

### Verification scope

- During development, full verification is done only on this machine's macOS arm64: code checks, desktop E2E, CLI tests and the full real-resource chain.
- Other platforms get only resource structure checks. The Windows entry, Git Bash PATH, x64 emulation and Linux running are verified manually or in a separate task. Full-platform completion is not claimed before that.

## Implementation order

The implementation tickets are 02 to 14 under `docs/issues/preinstalled-tools/`, with dependencies written in each ticket's "Blocked by". The steps below correspond to them:

1. Specs: this document, each tool's spec, the CLI spec (this change).
2. Contract and preinstall process: the catalog, record and state schema carry `toolId`; a subtree per tool; one owner per tool; a serial queue; two switches; entry derivation; rewrite and re-sign; simplified deletion and cleanup; delete the old environment variable `SPARK_PREINSTALLED_TOOLS_RECORD` together with the call marker, the delete gate and the deletion intent record. Maintain the small-package E2E candidates at the same time.
3. Packaging tools: extract `scripts/preinstalled-tools/common/` and migrate the LibreOffice converter; add converters for Python, Poppler, Pandoc and qpdf; produce real macOS arm64 resources locally.
4. Host: inject PATH and `SPARK_PREINSTALLED_TOOLS_AVAILABLE`; Host startup no longer waits for Main to read the catalog.
5. Plugins: change the calling style and the unified entries per each tool's spec, add the engineering gate, and bump versions.
6. UI: multiple cards, switches, queue and upgrade copy, internationalization.
7. Full-chain acceptance of real resources on local macOS arm64, including Poppler's Chinese PDF acceptance.

## Differences from 01

| What 01 specified                                                                        | Now                                                                                                                  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Preinstall only LibreOffice                                                              | Preinstall five tools, and the chain does not distinguish tools                                                      |
| `SPARK_PREINSTALLED_TOOLS_RECORD` points to LibreOffice's install record, and the unified entry reads and checks the record | A fixed entry directory at the very front of PATH, plus `SPARK_PREINSTALLED_TOOLS_AVAILABLE=1` to mean local desktop; the Agent does not read install records |
| The record address carries the target identity: `records/<resourceId>/<version>-<platform>-<arch>/installation.json` | `tools/<toolId>/installation.json`                                                                  |
| Call marker `usage/`, delete gate, `deleting-record.json`, `installationId`              | Deleted. On deletion, withdraw the entries first, then do the in-use process check                                   |
| Three sets of cleanup rules at startup                                                   | One rule: keep only the directory the install record points to                                                       |
| Decision #12: do not keep using the old managed version before the new version is ready  | Keep using the old version before the new version is ready                                                           |
| Decision #4: plugin changes go to the upstream plugin repository first                   | This repository is authoritative                                                                                     |
| Download addresses could use an explicit list or regional grouping                       | Only `archive.path` is stored; Main derives download addresses from an ordered base list                             |
| Check the archive identity file at install time                                          | Checked at packaging and release time                                                                                |
| One state, one card, commands without a tool identity                                    | One state and one card per tool, and commands carry `toolId`                                                         |
| No per-tool usage switch                                                                 | Each tool has an "Agent uses the preinstalled version" switch                                                        |
| The run check hard-codes LibreOffice parameters in common code                           | The run check runs by the entry definition, with parameters from the catalog                                         |

## Out of scope for this phase

- Node.js and npm packages, for example docx, pptxgenjs, pdf-lib, playwright, sharp. To be done in the next phase; the entry mechanism of this phase must be able to cover them directly.
- Optional dependencies that a plugin says to "ask the user first": tectonic, Chromium; Ghostscript and tesseract that are only mentioned in tables and never called; pytesseract, which needs tesseract itself.
- Python packages that the main flows do not call: markitdown, adjustText.
- PyMuPDF: legal review did not pass, not preinstalled. When the user needs it, it is installed into the overlay with the preinstalled Python per the plugin flow, see the [Python spec](python.md#overlay).
- Standalone font resources. The LibreOffice resource carries its own Chinese fonts; the plugins' existing font install flow is unchanged.
- Dependency resolution, user-chosen versions, an online catalog, and updates independent of App releases.
- A "fallback" entry approach placed at the end of PATH.
- Taking over general commands with package environments such as `python3` and `node`.
- Deployment and management entries for remote, Web, mobile and the standalone CLI.
- Automatic pause, resume and resend of tasks; resumable downloads.
- Fixing existing defects of the document plugins, see the tickets starting at [document plugin defects](../issues/document-plugin-defects/01-missing-html2pdf-script.md).
