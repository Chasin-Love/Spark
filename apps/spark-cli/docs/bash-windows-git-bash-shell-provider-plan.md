# Windows Shell Provider Phased Implementation Plan

> **Requirement for the executing agent:** When implementing this plan you must execute task by task, and use `superpowers:executing-plans`. All task steps are tracked with checkboxes (`- [ ]`).

**Goal:** Phase 1 adds Git Bash auto-resolution for the `Bash` tool on Windows and reserves an external shell injection entry; Phase 2 then wires up the "Integrated terminal shell" setting, enumeration of the current local shells and UI integration.

**Architecture:** Keep `Bash` as the provider-visible tool, and keep `ExecutionPort` as the only process boundary. Phase 1 only adds shell provider selection on the internal execution path where `command.shellProfile === "posix-bash"`, preferring an externally injected shell override, then auto-detecting Git Bash, and finally falling back to the existing `ComSpec` / `cmd.exe`. Phase 2 maps the user's choice to the Phase 1 shell override through AppSettings and SettingsPage, without putting UI selection logic into the adapter.

**Tech stack:** TypeScript, Node.js `child_process.spawn`, `path.win32`, `path.posix`, Vitest adapter/core tests, the existing `ExecutionPort` contract, Spark AppSettings, SettingsPage.

---

## Phase Boundaries

### Phase 1: Windows Bash shell resolve + external injection entry

This phase does:

- The Windows `Bash` tool auto-detects Git Bash.
- When Git Bash cannot be detected, keep the `ComSpec ?? "cmd.exe"` fallback.
- Add an internal shell override contract, allowing the outside to specify the shell actively when constructing an `ExecutionRequest`.
- The override takes effect only on the internal path of the Bash tool with `shellProfile === "posix-bash"`.
- cwd capture changes from "choose the wrapper by platform" to "choose the wrapper by the actual shell dialect".
- Do not add a settings page, enumerate the current local shells, or do UI integration.

At acceptance of this phase, the execution chain must be able to accept this kind of external injection:

```ts
const request: ExecutionRequest = {
  command: {
    mode: "shell",
    command: "arr=(a b); printf '%s\\n' \"${arr[1]}\"",
    shellProfile: "posix-bash",
    shellOverride: {
      dialect: "git-bash",
      id: "git-bash:C:\\Program Files\\Git\\bin\\bash.exe",
      label: "Git Bash",
      path: "C:\\Program Files\\Git\\bin\\bash.exe",
      source: "user-config",
    },
  },
  cwd: "C:\\repo",
  captureCwdAfterSuccess: true,
};
```

### Phase 2: User-configurable "Integrated terminal shell"

This phase does:

- Add a Windows-only "Integrated terminal shell" dropdown to the settings panel.
- The first dropdown item is "Auto-select".
- The remaining dropdown items come from the shell options recognizable on the current local machine.
- Once the user actively chooses a shell, that choice becomes the highest priority for Bash shell resolve.
- When the user chooses "Auto-select" or there is no setting, fall back to the Phase 1 automatic Git Bash detection, then fall back to `cmd.exe`.
- Add a shell enumeration service, settings persistence, UI, i18n and integration tests.

This phase does not do:

- Do not treat WSL as a local Bash fallback.
- Do not add a provider-visible `PowerShell` tool.
- Do not change the default behavior of the generic `ExecutionPort` shell mode.

## Target Behavior Baseline

### Windows Git Bash resolver

Git Bash auto-resolution order:

1. Check `C:\Program Files\Git\bin\bash.exe`.
2. Check `C:\Program Files (x86)\Git\bin\bash.exe`.
3. Find `git` in PATH, then infer `..\..\bin\bash.exe` from the location of `git.exe`.
4. If none is found, return `null`, and the caller falls back.

Windows paths and Git Bash paths need two-way conversion:

- Windows path -> Git Bash path：
  - `C:\repo` or `C:/repo` -> `/c/repo`
  - UNC `\\server\share` -> `//server/share`
  - In other cases replace backslashes with slashes
- Git Bash path -> Windows path：
  - `//server/share` -> `\\server\share`
  - `/cygdrive/c/repo` -> `C:\repo`
  - `/c/repo` -> `C:\repo`
  - In other cases replace slashes with backslashes

The bash provider is not a bare shell path, but a provider shape:

- `type: "bash"`
- `shellPath`
- `detached: true`
- `buildExecCommand(command, options)`：
  - generate a POSIX shell wrapper
  - optionally source a shell snapshot
  - disable `extglob` / zsh extended glob
  - run the user command through `eval <quoted command>`
  - write `pwd -P` into the cwd capture file
  - on Windows, convert the temp/cwd file paths to Git Bash paths before embedding them in the shell script
- `getSpawnArgs(commandString)`：
  - with no snapshot return `["-c", "-l", commandString]`
  - with a snapshot skip `-l`
- the spawn env contains `SHELL=<shellPath>` and `GIT_EDITOR=true`

Windows sets no startup gate: when Git Bash is missing it falls back to `cmd.exe`, rather than making the CLI fail to start or prompting to install.

### Provider-visible Boundary

- This feature should not change the provider-visible `Bash` tool name. Even if Windows uses Git Bash internally, the model still sees the `Bash` tool.
- The shell provider only affects the executor, not tool exposure or the tool description branch.
- If Spark later adds a provider-visible `PowerShell` tool, the shell tool wording in the main prompt needs to be reassessed. That capability is not part of this plan.

## Current Spark State

Spark files checked:

- `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
- `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`
- `apps/spark-cli/packages/adapters/src/exec/index.ts`
- `apps/spark-cli/packages/adapters/src/exec/bash-shell-provider.ts`
- `apps/spark-cli/packages/adapters/src/exec/cwd-capture.ts`
- `apps/spark-cli/packages/adapters/src/exec/outputEncoding.ts`
- `apps/spark-cli/packages/core/src/tool/read-file-state.ts`
- `packages/shared/src/protocol.ts`
- `packages/shared/src/validationAppSettings.ts`
- `packages/services/src/system/system.ts`
- `packages/services/src/system/systemService.ts`
- `packages/ui/src/SettingsPage.tsx`
- `packages/ui/src/settingsPageHelpers.tsx`
- `apps/spark-cli/docs/design/v2/tool/04-bash.md`
- `apps/spark-cli/docs/bash-shell-provider.md`
- `apps/spark-cli/docs/bash-cwd-persistence-plan.md`

Current execution chain:

1. The `Bash` handler creates the `ExecutionRequest`:
   - `command.mode = "shell"`
   - `command.shellProfile = "posix-bash"`
   - a foreground command sets `captureCwdAfterSuccess = true`
2. `NodeExecutionAdapter.spawnChild()`：
   - the env is built through `buildExecutionEnv()`
   - the cwd capture wrapper is created through `createCwdCapturePlan(request, platform)`
   - the spawn shape is resolved through `resolveExecutionCommand(capturePlan.command, ...)`
   - the child process is executed with `shell`, `cwd`, `env`, stdio, timeout and output budget
3. `resolveExecutionCommand()` calls `resolvePosixBashShell()` only when `platform !== "win32"`.
4. On Windows shell mode goes through `resolveShell()`, that is `ComSpec ?? "cmd.exe"`.

Current Windows constraints:

- `docs/design/v2/tool/04-bash.md` currently says the Windows default shell mode uses `ComSpec` / `cmd.exe`, and must not search for Git Bash covertly by default. Phase 1 needs to update this contract: Git Bash auto-detection may take effect only within the internal path of the Bash tool where `shellProfile === "posix-bash"`.
- `cwd-capture.ts` currently selects the wrapper by `platform`:
  - Windows: `cmd.exe` syntax, using `%ERRORLEVEL%` and `exit /b`
  - non-Windows: POSIX syntax, using `$?` and `pwd -P`
- So if Git Bash were enabled directly on Windows without restructuring cwd capture, the `cmd.exe` wrapper would be thrown into Bash execution, and foreground Bash commands would break.

Existing reusable capabilities:

- `read-file-state.ts` can already normalize the `/c/...` Git Bash drive alias on Windows.
- `outputEncoding.ts` already adds a UTF-8 text environment for the child process, and handles Windows output decoding.
- `buildExecutionEnv()` already handles env keys with Windows case-insensitive semantics.
- background execution already does no cwd capture, so background mainly needs shell resolution and the output path to stay stable.
- `AppSettings` already has terminal-related fields: `terminalInheritSystemProfile`, `terminalFontFamily`. The Phase 2 "Integrated terminal shell" should follow the AppSettings persistence path, but must not reuse the font/profile fields.

## Target Contract

### Phase 1 resolver priority

Shell selection priority for the Windows `Bash` tool:

1. If `ExecutionCommand.shellOverride` exists, `source === "user-config"`, the path is still executable, and the dialect is a Windows dialect supported by the adapter, use that override.
2. With no override, or an override that is no longer valid, auto-detect Git Bash:
   - `C:\Program Files\Git\bin\bash.exe`
   - `C:\Program Files (x86)\Git\bin\bash.exe`
   - infer `..\..\bin\bash.exe` from `git.exe` in PATH
3. When auto-detection fails, fall back to the current `ComSpec ?? "cmd.exe"` behavior.

Phase 1 adds no environment variable that reads the shell path:

- explicit shell selection is injected only through the internal `shellOverride`
- PowerShell is not switched through an environment variable
- Windows users are not required to install Git Bash

### Phase 2 user setting contract

Setting item:

- UI text: `Integrated terminal shell`
- Display scope: Windows only; based on host `systemService.info().platform === "win32"`, not the browser platform.
- Default value: `Auto-select`
- After the user actively chooses a shell: mapped with the highest priority to the Phase 1 `shellOverride`.
- After the user restores `Auto-select`: clear the override, take the Phase 1 automatic Git Bash detection, then fall back to `cmd.exe`.

Suggested internal setting shape:

```ts
export type IntegratedTerminalShellSelection =
  | {
      mode: "auto";
    }
  | {
      mode: "shell";
      dialect: "cmd" | "git-bash";
      id: string;
      label: string;
      path: string;
    };
```

Notes:

- The Phase 2 local enumeration can discover more shells, but the first version only treats `cmd` and `git-bash` as dialects supported by Bash execution.
- PowerShell is not connected to the Bash tool in this plan. To support PowerShell, add a provider-visible `PowerShell` tool or a separate runtime semantic.
- WSL is not connected as a local Bash fallback in this plan. WSL should be designed as a remote/workspace adapter.

## Explicitly Not Doing

- Do not add a provider-visible `PowerShell` tool.
- Do not add a Windows startup gate (a missing Git Bash/PowerShell does not block startup).
- Do not add WSL as the default Bash provider.
- Do not run a local Windows workspace through `wsl.exe`.
- Do not change generic `mode: "shell"` calls that have no `shellProfile`.
- Do not change the `.cmd` / `.bat` / `.exe` resolution of argv-mode.
- Phase 1 adds no settings schema, no UI, and no shell enumeration service.
- Phase 2 does not change the provider-visible Bash result content, nor the Bash permission policy.

## WSL Decision

WSL does not enter this round of implementation.

Reasons:

- Git Bash is a Windows process that basically shares the Windows file system view, and can live inside the existing local `ExecutionPort`.
- WSL is a different Linux runtime and filesystem boundary. `C:\repo`, `/mnt/c/repo`, `/home/user/repo` and `\\wsl$\...` all need clear semantics for workspace identity, filesystem adapter, artifact, background log and Read/Edit path mapping.
- If `wsl.exe -- bash -lc ...` were used as a shell fallback, the provider-visible Bash might look successful, while the command has actually quietly run in a different filesystem and process environment.

Later suggestions for WSL:

- Design WSL as a remote/workspace adapter, referring to the boundaries of SSH/remote workspaces, rather than treating it as a local Windows `Bash` fallback.

## Shell Dependency Impact Surface

| Area | Current dependency | Phase 1 impact | Phase 2 impact | Planned action |
| --- | --- | --- | --- | --- |
| Bash handler | Always sets `shellProfile: "posix-bash"` | No need to read settings | Needs an override injected from runtime/settings | Phase 2 injects at the handler dependency layer, and does not let UI logic enter the adapter |
| Execution contract | `shellProfile?: "posix-bash"` | Add an internal `shellOverride` | AppSettings maps to `shellOverride` | State the internal purpose clearly in the contract comment |
| Shell resolver | Looks for bash/zsh only when `platform !== "win32"` | Add Windows override/Git Bash/cmd fallback | Use the user-selection priority | The resolver returns a shell dialect / spawn plan |
| Cwd capture | Selects the wrapper by `platform` | Change to by shell dialect | cmd/git-bash chosen by the user both reuse it | Add a `ShellDialect`-aware wrapper |
| Captured cwd readback | Treats the file content directly as a host path | Git Bash returns `/c/...` | Same as Phase 1 | Convert back to a Windows path before `statSync` |
| Temp/cwd capture file path | Embeds the host path directly | Git Bash needs `/c/...` | Same as Phase 1 | Convert to a Git Bash path before embedding in the shell |
| Spawn `cwd` | Node spawn uses the request cwd | Git Bash can accept a Windows cwd | Same as Phase 1 | Keep the Windows host path |
| Env | Windows env keys are case-insensitive | Git Bash adds `SHELL`, `GIT_EDITOR` | Same when the user chooses Git Bash | Reuse the existing env key handling |
| Output decoding | Windows may be a code page | Git Bash is usually UTF-8 | Same as Phase 1 | Keep the existing decoder, add UTF-8 verification |
| Stdin | stdin is closed after writing | Shell selection should not affect it | Same as Phase 1 | Add a Windows real-world prompt case |
| Background Bash | No cwd capture | The resolver should still take effect | The user-chosen shell should still take effect | Add a background shellProfile test |
| Output artifact | The result path is a Windows host path | The provider-visible file path should still be a host path | Same as Phase 1 | Do not convert artifact/log paths in the result content |
| Read-state | Already handles the `/c/...` alias | Git Bash paths appear more often | Same as Phase 1 | Reuse and add coverage as needed |
| Permission/parser | The Bash parser assumes Bash-ish syntax | Bash syntax is more real on Windows | Same as Phase 1 | This plan does not change the permission policy |
| Hooks/config runner | Generic shell or explicit hook shell | Should not be affected by the Bash shellProfile | The setting should not affect hooks | `shellProfile` continues to be used only internally by the Bash tool |
| Settings/AppSettings | No shell selection field | No change | Add `integratedTerminalShell` | schema + settings service normalization |
| System service | Only `info()` | No change | Add a shell enumeration method | Return candidates only on Windows |
| SettingsPage | Terminal profile/font | No change | Windows-only dropdown | Use the host platform to decide display |
| Web remote | Operates through the host service | No change | Settings updates still go through the existing host service | Do not add a separate agent runtime |

## File Structure

### Phase 1 files

- Modify: `apps/spark-cli/docs/design/v2/tool/04-bash.md`
  - Update the Windows contract, allowing the `Bash` tool to use Git Bash on a best-effort basis.
  - Record that the shell override is an internal execution injection entry, not a provider-visible schema.
  - Keep the guarantees "Git Bash is not required" and "fall back to cmd.exe".

- Modify: `apps/spark-cli/docs/bash-shell-provider.md`
  - Add a note: the Windows shell provider is covered by this phased plan.
  - Keep the historical semantics of the original macOS/Linux plan.

- Modify: `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`
  - Add `ExecutionShellDialect` / `ExecutionShellOverride`.
  - Add `shellOverride?: ExecutionShellOverride` to the shell command.
  - State in a comment that it is for the internal execution path of the Bash tool only.

- Modify: `apps/spark-cli/packages/adapters/src/exec/bash-shell-provider.ts`
  - Add the Windows Git Bash resolver.
  - Add Windows path <-> Git Bash path conversion helpers.
  - Add shell provider metadata.

- Modify: `apps/spark-cli/packages/adapters/src/exec/cwd-capture.ts`
  - Add shell-dialect-aware cwd capture.
  - Keep the existing cmd wrapper and POSIX wrapper.
  - Under Git Bash convert the cwd capture file path and the readback path.

- Modify: `apps/spark-cli/packages/adapters/src/exec/index.ts`
  - Connect the shell provider metadata.
  - Pass the shell dialect into cwd capture.
  - Keep generic shell mode unchanged.

- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`
  - Add focused unit tests for override priority, resolver, cwd capture, readback, fallback and background.

### Phase 2 files

- Modify: `packages/shared/src/protocol.ts`
  - Add `IntegratedTerminalShellSelection` and `AppSettings.integratedTerminalShell`.

- Modify: `packages/shared/src/validationAppSettings.ts`
  - Add the settings schema / patch schema.
  - Normalize empty values to `{ mode: "auto" }` or `undefined`.

- Modify: `packages/services/src/setting/settingService.ts`
  - Normalize the `integratedTerminalShell` patch.

- Modify: `packages/services/src/system/system.ts`
  - Add `listIntegratedTerminalShells(): Promise<IntegratedTerminalShellOption[]>`.

- Modify: `packages/services/src/system/systemService.ts`
  - On Windows enumerate `cmd.exe` and Git Bash.
  - Non-Windows returns an empty list, or returns only candidates the current platform will support later; the UI in this plan only consumes Windows.

- Modify: `packages/ui/src/SettingsPage.tsx`
  - Read and save `integratedTerminalShell`.
  - Fetch the system shell options.

- Modify: `packages/ui/src/settingsPageHelpers.tsx`
  - Render the "Integrated terminal shell" dropdown under the Windows-only condition.
  - The first item is "Auto-select".

- Modify: `packages/ui/src/i18n/locales/zh-CN.ts`
  - Add the zh-CN text.

- Modify: `packages/ui/src/i18n/locales/en-US.ts`
  - Add the English text.

- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
  - Read the shell override mapped in Phase 2 from the runtime dependencies.
  - Pass `command.shellOverride` when constructing the `ExecutionRequest`.

- Modify: related tests
  - `packages/shared/test/forgeEndpoint.test.ts` or the existing settings schema test file.
  - `packages/services/test/settingService.test.ts`。
  - `packages/services/test/systemService.test.ts`。
  - `packages/ui/test/settingsDataBaseDirControl.test.ts` or a new settings shell row test.
  - `apps/spark-cli/packages/core/tests/bash-handler.test.ts`。

## Phase 1 Implementation Tasks

### Task 1: Update the Bash Windows contract spec

**Files:**

- Modify: `apps/spark-cli/docs/design/v2/tool/04-bash.md`
- Modify: `apps/spark-cli/docs/bash-shell-provider.md`

- [ ] **Step 1: Update the Windows contract text**

Replace the current absolute rule "must not search for Git Bash covertly" with:

```markdown
- Windows `Bash` tool may best-effort use Git Bash when Git for Windows is already installed and detectable. Git Bash remains optional: if it cannot be resolved, `Bash` falls back to the existing `ComSpec` / `cmd.exe` shell path.
- Windows `Bash` tool may accept an internal shell override from Spark runtime settings. A valid user-configured override has higher priority than automatic Git Bash detection.
- Spark must not require Git Bash, MSYS2, Cygwin, or WSL to run the built-in `Bash` tool.
- Generic `ExecutionPort` shell mode on Windows continues to use `ComSpec` / `cmd.exe`; Git Bash auto-detection and shell override apply only to `command.shellProfile === "posix-bash"` created by the `Bash` tool.
```

- [ ] **Step 2: Record the handling of a missing Git Bash**

Add the note:

```markdown
Spark does not add a Git Bash path environment variable or Windows startup gates. Missing Git Bash is a fallback condition, not a startup failure.
```

- [ ] **Step 3: Run the doc check**

Run:

```bash
git diff --check -- apps/spark-cli/docs/design/v2/tool/04-bash.md apps/spark-cli/docs/bash-shell-provider.md
```

Expected: no whitespace error.

### Task 2: Add the internal shell override contract

**Files:**

- Modify: `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`
- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`

- [ ] **Step 1: Write the failing override priority test first**

New test:

```ts
it("uses a valid user-configured Windows Git Bash override before auto detection", () => {
  const resolved = resolveExecutionCommand(
    {
      mode: "shell",
      command: "printf 'ok\\n'",
      shellProfile: "posix-bash",
      shellOverride: {
        dialect: "git-bash",
        id: "git-bash:D:\\Tools\\Git\\bin\\bash.exe",
        label: "Git Bash",
        path: "D:\\Tools\\Git\\bin\\bash.exe",
        source: "user-config",
      },
    },
    {
      env: {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
        PATH: "C:\\Windows\\System32",
      },
      exists: (path) =>
        path === "D:\\Tools\\Git\\bin\\bash.exe" ||
        path === "C:\\Program Files\\Git\\bin\\bash.exe",
      platform: "win32",
    },
  );

  expect(resolved).toMatchObject({
    args: ["-c", "-l", expect.any(String)],
    cwdDialect: "git-bash",
    file: "D:\\Tools\\Git\\bin\\bash.exe",
    shell: false,
  });
});

it("falls back to auto detection when the user-configured shell no longer exists", () => {
  const resolved = resolveExecutionCommand(
    {
      mode: "shell",
      command: "printf 'ok\\n'",
      shellProfile: "posix-bash",
      shellOverride: {
        dialect: "git-bash",
        id: "git-bash:D:\\Missing\\bash.exe",
        label: "Git Bash",
        path: "D:\\Missing\\bash.exe",
        source: "user-config",
      },
    },
    {
      env: {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
        PATH: "C:\\Windows\\System32",
      },
      exists: (path) => path === "C:\\Program Files\\Git\\bin\\bash.exe",
      platform: "win32",
    },
  );

  expect(resolved).toMatchObject({
    cwdDialect: "git-bash",
    file: "C:\\Program Files\\Git\\bin\\bash.exe",
    shell: false,
  });
});
```

- [ ] **Step 2: Add the types to the contract**

Before `ExecutionCommand` add:

```ts
export type ExecutionShellDialect = "cmd" | "posix" | "git-bash";

export interface ExecutionShellOverride {
  /**
   * Stable id from settings/UI. Adapter must not parse semantics from this field.
   */
  id?: string;
  /** Human-readable label for diagnostics only. */
  label?: string;
  /** Absolute shell executable path in host OS path syntax. */
  path: string;
  /** Shell syntax and cwd capture dialect used by this shell. */
  dialect: ExecutionShellDialect;
  /** Current supported source. Future callers may add internal test/runtime sources explicitly. */
  source: "user-config";
}
```

On the shell command shape add:

```ts
      /**
       * Internal shell override selected by Spark runtime settings. This is only honored for
       * Bash tool commands with shellProfile === "posix-bash"; generic shell execution must ignore it.
       */
      shellOverride?: ExecutionShellOverride;
```

- [ ] **Step 3: Run the contract typecheck**

Run:

```bash
pnpm --filter @spark/contracts typecheck
```

Expected: PASS. If the package has no separate typecheck script, run the nearest package-level typecheck that covers contracts, and write the command in the verification record.

### Task 3: First add failing tests for the Windows Git Bash resolver and path conversion

**Files:**

- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`

- [ ] **Step 1: Write the resolver failing test**

New test:

```ts
it("resolves Windows Git Bash from the default Program Files path for posix-bash", () => {
  const resolved = resolveExecutionCommand(
    {
      mode: "shell",
      command: "printf 'ok\\n'",
      shellProfile: "posix-bash",
    },
    {
      env: {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
        PATH: "C:\\Windows\\System32",
      },
      exists: (path) => path === "C:\\Program Files\\Git\\bin\\bash.exe",
      platform: "win32",
    },
  );

  expect(resolved).toMatchObject({
    args: ["-c", "-l", expect.any(String)],
    cwdDialect: "git-bash",
    file: "C:\\Program Files\\Git\\bin\\bash.exe",
    shell: false,
  });
});

it("falls back to ComSpec when Windows Git Bash cannot be resolved", () => {
  const resolved = resolveExecutionCommand(
    {
      mode: "shell",
      command: "dir",
      shellProfile: "posix-bash",
    },
    {
      env: {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
        PATH: "C:\\tools",
      },
      exists: () => false,
      platform: "win32",
    },
  );

  expect(resolved).toEqual({
    args: [],
    cwdDialect: "cmd",
    file: "dir",
    shell: "C:\\Windows\\System32\\cmd.exe",
  });
});
```

- [ ] **Step 2: Add the path conversion test**

New test for the exported helper:

```ts
expect(windowsPathToGitBashPath("C:\\repo\\sub")).toBe("/c/repo/sub");
expect(windowsPathToGitBashPath("C:/repo/sub")).toBe("/c/repo/sub");
expect(windowsPathToGitBashPath("\\\\server\\share\\repo")).toBe("//server/share/repo");
expect(gitBashPathToWindowsPath("/c/repo/sub")).toBe("C:\\repo\\sub");
expect(gitBashPathToWindowsPath("/cygdrive/d/repo")).toBe("D:\\repo");
expect(gitBashPathToWindowsPath("//server/share/repo")).toBe("\\\\server\\share\\repo");
```

- [ ] **Step 3: Run the targeted tests and confirm they fail first**

Run:

```bash
pnpm --filter @spark/adapters test -- --run tests/exec.test.ts -t "Windows Git Bash"
```

Expected: FAIL before implementation, because the Windows Git Bash resolver/path helper does not exist yet, or Windows still falls back to ComSpec.

### Task 4: Implement the Windows shell provider resolver

**Files:**

- Modify: `apps/spark-cli/packages/adapters/src/exec/bash-shell-provider.ts`
- Modify: `apps/spark-cli/packages/adapters/src/exec/index.ts`

- [ ] **Step 1: Add the structured provider shape**

Add:

```ts
export interface BashShellProvider {
  dialect: ExecutionShellDialect;
  envOverlay?: Record<string, string>;
  file: string;
  getSpawnArgs(command: string): string[];
  shell: boolean | string;
}
```

Add to `ResolvedSpawnCommand`:

```ts
export interface ResolvedSpawnCommand {
  args: string[];
  cwdDialect: ExecutionShellDialect;
  envOverlay?: Record<string, string>;
  file: string;
  shell: boolean | string;
}
```

- [ ] **Step 2: Add the Windows Git Bash resolver helper**

Implement:

```ts
const WINDOWS_GIT_BASH_PATHS = [
  "C:\\Program Files\\Git\\bin\\bash.exe",
  "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
] as const;

export function resolveWindowsGitBashShell(
  env: NodeJS.ProcessEnv,
  exists?: ExecutableCheck,
): string | undefined {
  for (const candidate of WINDOWS_GIT_BASH_PATHS) {
    if (isExecutableCandidate(candidate, exists)) return candidate;
  }

  const gitExe = windowsExecutableCandidates("git", env).find((candidate) =>
    isExecutableCandidate(candidate, exists),
  );
  if (!gitExe) return undefined;

  const inferred = win32.normalize(
    win32.join(win32.dirname(gitExe), "..", "..", "bin", "bash.exe"),
  );
  return isExecutableCandidate(inferred, exists) ? inferred : undefined;
}
```

Extract the existing `windowsExecutableCandidates()` helper from `index.ts` for reuse, ensuring argv-mode resolution and Git Bash detection use the same PATH/PATHEXT rules.

- [ ] **Step 3: Add the path conversion helpers**

Implement:

```ts
export function windowsPathToGitBashPath(value: string): string {
  if (value.startsWith("\\\\")) return value.replaceAll("\\", "/");
  const driveMatch = value.match(/^([A-Za-z]):[/\\]?/u);
  if (driveMatch) {
    const rest = value.slice(2).replaceAll("\\", "/");
    return `/${driveMatch[1]!.toLowerCase()}${rest.startsWith("/") ? rest : `/${rest}`}`;
  }
  return value.replaceAll("\\", "/");
}

export function gitBashPathToWindowsPath(value: string): string {
  if (value.startsWith("//")) return value.replaceAll("/", "\\");
  const cygdrive = value.match(/^\/cygdrive\/([A-Za-z])(\/|$)/u);
  if (cygdrive) {
    const rest = value.slice(`/cygdrive/${cygdrive[1]}`.length).replaceAll("/", "\\");
    return `${cygdrive[1]!.toUpperCase()}:${rest || "\\"}`;
  }
  const drive = value.match(/^\/([A-Za-z])(\/|$)/u);
  if (drive) {
    const rest = value.slice(2).replaceAll("/", "\\");
    return `${drive[1]!.toUpperCase()}:\\${rest}`;
  }
  return value.replaceAll("/", "\\");
}
```

- [ ] **Step 4: override takes priority over auto detection**

Implement the priority:

```ts
function resolveWindowsBashShellProvider(options: {
  env: NodeJS.ProcessEnv;
  exists?: ExecutableCheck;
  override?: ExecutionShellOverride;
}): BashShellProvider | undefined {
  const override = options.override;
  if (override?.source === "user-config" && isExecutableCandidate(override.path, options.exists)) {
    if (override.dialect === "git-bash") return createGitBashProvider(override.path);
    if (override.dialect === "cmd") return createWindowsCmdProvider(options.env, override.path);
  }

  const gitBash = resolveWindowsGitBashShell(options.env, options.exists);
  return gitBash ? createGitBashProvider(gitBash) : undefined;
}
```

`resolveExecutionCommand()` calls this helper only when `command.mode === "shell" && command.shellProfile === "posix-bash"`. Generic shell mode does not read `shellOverride`.

- [ ] **Step 5: Run the resolver tests**

Run:

```bash
pnpm --filter @spark/adapters test -- --run tests/exec.test.ts -t "Windows Git Bash|user-configured Windows Git Bash"
```

Expected: the resolver/path conversion/override priority tests PASS; Git Bash tests involving foreground cwd capture may still fail until Task 5 is complete.

### Task 5: Make cwd capture shell-dialect aware

**Files:**

- Modify: `apps/spark-cli/packages/adapters/src/exec/cwd-capture.ts`
- Modify: `apps/spark-cli/packages/adapters/src/exec/index.ts`
- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`

- [ ] **Step 1: Change the `createCwdCapturePlan` parameters**

Change to:

```ts
export function createCwdCapturePlan(
  request: ExecutionRequest,
  options: {
    dialect: ExecutionShellDialect;
    platform: NodeJS.Platform;
  },
): CwdCapturePlan
```

- [ ] **Step 2: Generate the wrapper by dialect**

Use:

```ts
const wrappedCommand =
  options.dialect === "cmd"
    ? createWindowsCmdCwdCaptureCommand(request.command.command, cwdFilePath)
    : createPosixCwdCaptureCommand(
        request.command.command,
        options.dialect === "git-bash" ? windowsPathToGitBashPath(cwdFilePath) : cwdFilePath,
      );
```

- [ ] **Step 3: Convert the Git Bash readback path back to a Windows path**

Change `readCapturedCwd` to:

```ts
export function readCapturedCwd(
  cwdFilePath: string | undefined,
  options: { dialect: ExecutionShellDialect },
): string | undefined
```

Convert before `statSync(value)`:

```ts
const hostValue = options.dialect === "git-bash" ? gitBashPathToWindowsPath(value) : value;
```

- [ ] **Step 4: Resolve the shell provider only once in `spawnChild`**

Recommended flow:

```ts
const env = buildExecutionEnv(...);
const resolvedCommand = resolveExecutionCommand(request.command, {
  cwd: request.cwd,
  env,
  platform: this.platform,
});
const capturePlan = createCwdCapturePlan(request, {
  dialect: resolvedCommand.cwdDialect,
  platform: this.platform,
});
const spawnCommand =
  capturePlan.command === request.command
    ? resolvedCommand
    : applyResolvedShellProvider(resolvedCommand, capturePlan.command);
```

Note when implementing: do not call the resolver again because of the cwd capture wrapper, which would make override/auto detection inconsistent before and after.

- [ ] **Step 5: Add cwd capture tests**

New:

```ts
it("uses POSIX cwd capture syntax for Windows Git Bash", () => {
  const plan = createCwdCapturePlan(
    {
      command: {
        mode: "shell",
        command: "cd subdir",
        shellProfile: "posix-bash",
      },
      captureCwdAfterSuccess: true,
    },
    { dialect: "git-bash", platform: "win32" },
  );

  expect(plan.command.command).toContain("__forge_status=$?");
  expect(plan.command.command).toContain("pwd -P >");
  expect(plan.command.command).not.toContain("%ERRORLEVEL%");
});
```

Add one more pure function test:

```ts
expect(normalizeCapturedCwdForHost("/c/path/to/repo", "git-bash")).toBe("C:\\path\\to\\repo");
expect(normalizeCapturedCwdForHost("C:\\path\\to\\repo", "cmd")).toBe("C:\\path\\to\\repo");
```

- [ ] **Step 6: Run the cwd tests**

Run:

```bash
pnpm --filter @spark/adapters test -- --run tests/exec.test.ts -t "cwd capture"
```

Expected: the existing POSIX and cmd cwd capture tests still PASS; the new Git Bash cwd capture tests PASS.

### Task 6: Keep generic Windows execution behavior unchanged

**Files:**

- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`

- [ ] **Step 1: Keep the generic shell fallback test**

Keep or update the assertion:

```ts
it("keeps generic Windows shell commands on the legacy shell path", () => {
  const resolved = resolveExecutionCommand(
    {
      mode: "shell",
      command: "dir",
      shellOverride: {
        dialect: "git-bash",
        id: "git-bash:C:\\Program Files\\Git\\bin\\bash.exe",
        label: "Git Bash",
        path: "C:\\Program Files\\Git\\bin\\bash.exe",
        source: "user-config",
      },
    },
    {
      env: {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
        SHELL: "C:\\Program Files\\Git\\bin\\bash.exe",
      },
      exists: () => {
        throw new Error("Git Bash resolver should not run without shellProfile");
      },
      platform: "win32",
    },
  );

  expect(resolved).toEqual({
    args: [],
    cwdDialect: "cmd",
    file: "dir",
    shell: "C:\\Windows\\System32\\cmd.exe",
  });
});
```

- [ ] **Step 2: Keep the argv mode test**

Run:

```bash
pnpm --filter @spark/adapters test -- --run tests/exec.test.ts -t "Windows .cmd"
pnpm --filter @spark/adapters test -- --run tests/exec.test.ts -t "Windows .exe"
```

Expected: the existing `.cmd` / `.bat` / `.exe` argv-mode tests still PASS.

### Task 7: Add shell provider coverage for the real Windows direction

**Files:**

- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`
- Modify: `apps/spark-cli/real-world-test-prompt/bash-shell-provider.md`

- [ ] **Step 1: Run the integration test when Windows + Git Bash is available**

If the runtime environment is Windows and Git Bash is detected, add a gated integration test:

```ts
it.skipIf(process.platform !== "win32" || !hasGitBash())(
  "runs Bash syntax through Git Bash on Windows",
  async () => {
    const adapter = createNodeExecutionAdapter();
    const result = await adapter.run({
      command: {
        mode: "shell",
        shellProfile: "posix-bash",
        command: "arr=(a b); printf 'array=%s\\n' \"${arr[1]}\"",
      },
      captureCwdAfterSuccess: true,
      timeoutMs: 5000,
    });

    expect(result.status).toBe("completed");
    expect(result.stdout.text).toContain("array=b");
  },
);
```

- [ ] **Step 2: The fallback integration test does not depend on the dev machine**

Cover it by injecting a resolver or a pure unit path, not depending on whether Git Bash is installed on the current machine:

```ts
expect(resolveExecutionCommand(dirCommand, existsAlwaysFalseWindowsOptions)).toEqual({
  args: [],
  cwdDialect: "cmd",
  file: "dir",
  shell: "C:\\Windows\\System32\\cmd.exe",
});
```

- [ ] **Step 3: Add a Windows section to the real-world prompt**

Add:

```markdown
## Windows Git Bash addendum

If this session is running on Windows, execute Bash calls that print `$0`, `${BASH_VERSION:-}`, `pwd -P`, an array expression, and process substitution.
```

Do not write expected output in the prompt file.

### Task 8: Phase 1 full verification

**Files:**

- No code files beyond previous tasks.

- [ ] **Step 1: Run the adapter focused tests**

Run:

```bash
pnpm --filter @spark/adapters test -- --run tests/exec.test.ts
```

Expected: PASS.

- [ ] **Step 2: Run the core Bash tests**

Run:

```bash
pnpm --filter @spark/core test -- --run tests/bash-handler.test.ts
```

Expected: PASS.

- [ ] **Step 3: Run the Bash conformance tests**

If the current branch has these tests, run:

```bash
pnpm --filter @spark/core test -- --run tests/bash-run-conformance.test.ts tests/bash-result-mapping.test.ts
```

Expected: PASS, or only known pre-existing skips.

- [ ] **Step 4: Run static checks**

Run:

```bash
pnpm lint
pnpm typecheck
```

Expected: PASS. If repo-wide checks fail because of unrelated workspace issues, record the specific failures, and additionally run the package-level checks that cover this change.

## Phase 2 Implementation Tasks

### Task 9: Add the settings schema

**Files:**

- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/validationAppSettings.ts`
- Modify: `packages/services/src/setting/settingService.ts`
- Modify: `packages/services/test/settingService.test.ts`

- [x] **Step 1: Add the AppSettings types**

Add in `protocol.ts`:

```ts
export type IntegratedTerminalShellDialect = "cmd" | "git-bash";

export type IntegratedTerminalShellSelection =
  | {
      mode: "auto";
    }
  | {
      mode: "shell";
      dialect: IntegratedTerminalShellDialect;
      id: string;
      label: string;
      path: string;
    };
```

Add to `AppSettings`:

```ts
  /** Windows Bash tool shell selection. Undefined or auto means runtime auto-detects Git Bash then falls back to cmd.exe. */
  integratedTerminalShell?: IntegratedTerminalShellSelection;
```

- [x] **Step 2: Add the validation schema**

Add in `validationAppSettings.ts`:

```ts
const integratedTerminalShellSchema = z.union([
  z.object({
    mode: z.literal("auto"),
  }),
  z.object({
    mode: z.literal("shell"),
    dialect: z.enum(["cmd", "git-bash"]),
    id: z.string().trim().min(1),
    label: z.string().trim().min(1),
    path: z.string().trim().min(1),
  }),
]);
```

`appSettingsObjectSchema` uses:

```ts
  integratedTerminalShell: integratedTerminalShellSchema
    .default({ mode: "auto" })
    .optional(),
```

`appSettingsPatchSchema` uses:

```ts
  integratedTerminalShell: integratedTerminalShellSchema.optional(),
```

- [x] **Step 3: settingService normalization**

Add in `normalizeSettingsPatch()`:

```ts
  if (
    "integratedTerminalShell" in normalizedPatch &&
    normalizedPatch.integratedTerminalShell?.mode === "auto"
  ) {
    normalizedPatch.integratedTerminalShell = undefined;
  }
```

- [x] **Step 4: settings test**

New:

```ts
it("normalizes integrated terminal shell auto selection back to default", async () => {
  const service = createSettingServiceForTest();
  await service.update({
    integratedTerminalShell: {
      dialect: "git-bash",
      id: "git-bash:C:\\Program Files\\Git\\bin\\bash.exe",
      label: "Git Bash",
      mode: "shell",
      path: "C:\\Program Files\\Git\\bin\\bash.exe",
    },
  });
  await service.update({ integratedTerminalShell: { mode: "auto" } });

  const settings = await service.get();
  expect(settings.integratedTerminalShell).toBeUndefined();
});
```

### Task 10: Add the local shell enumeration service

**Files:**

- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/services/src/system/system.ts`
- Modify: `packages/services/src/system/systemService.ts`
- Modify: `packages/services/test/systemService.test.ts`

- [x] **Step 1: Add the shell option type**

Add in `protocol.ts`:

```ts
export interface IntegratedTerminalShellOption {
  dialect: IntegratedTerminalShellDialect;
  id: string;
  label: string;
  path: string;
  source: "system" | "path";
}
```

- [x] **Step 2: Add a method to the system service interface**

Add to `ISystemService`:

```ts
  listIntegratedTerminalShells(): Promise<IntegratedTerminalShellOption[]>;
```

- [x] **Step 3: systemService Windows enumeration**

Implementation order:

```ts
const options: IntegratedTerminalShellOption[] = [];
options.push({
  dialect: "cmd",
  id: `cmd:${process.env.ComSpec ?? "cmd.exe"}`,
  label: "CMD",
  path: process.env.ComSpec ?? "cmd.exe",
  source: "system",
});
const gitBash = resolveWindowsGitBashShell(process.env);
if (gitBash) {
  options.push({
    dialect: "git-bash",
    id: `git-bash:${gitBash}`,
    label: "Git Bash",
    path: gitBash,
    source: "system",
  });
}
return dedupeShellOptions(options);
```

Non-Windows returns:

```ts
return [];
```

- [x] **Step 4: systemService tests**

New:

```ts
it("lists Windows cmd and Git Bash shell options when Git Bash is detectable", async () => {
  const service = createSystemService({
    env: {
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      PATH: "C:\\Program Files\\Git\\cmd",
    },
    exists: (path) => path === "C:\\Program Files\\Git\\bin\\bash.exe",
    platform: "win32",
  });

  await expect(service.listIntegratedTerminalShells()).resolves.toEqual([
    {
      dialect: "cmd",
      id: "cmd:C:\\Windows\\System32\\cmd.exe",
      label: "CMD",
      path: "C:\\Windows\\System32\\cmd.exe",
      source: "system",
    },
    {
      dialect: "git-bash",
      id: "git-bash:C:\\Program Files\\Git\\bin\\bash.exe",
      label: "Git Bash",
      path: "C:\\Program Files\\Git\\bin\\bash.exe",
      source: "system",
    },
  ]);
});
```

### Task 11: SettingsPage adds the Windows-only dropdown

**Files:**

- Read first: `DESIGN.md`
- Modify: `packages/ui/src/SettingsPage.tsx`
- Modify: `packages/ui/src/settingsPageHelpers.tsx`
- Modify: `packages/ui/src/i18n/locales/zh-CN.ts`
- Modify: `packages/ui/src/i18n/locales/en-US.ts`
- Modify: UI settings tests

- [x] **Step 1: Read the design spec**

Run:

```bash
sed -n '1,240p' DESIGN.md
```

Expected: the executor has read the color, radius, control, responsive, theme and internationalization rules.

- [x] **Step 2: Wire up SettingsPage state**

Add state in `SettingsPage.tsx`:

```ts
const [integratedTerminalShell, setIntegratedTerminalShell] =
  useState<IntegratedTerminalShellSelection>({ mode: "auto" });
const [integratedTerminalShellOptions, setIntegratedTerminalShellOptions] = useState<
  IntegratedTerminalShellOption[]
>([]);
```

After settings load:

```ts
setIntegratedTerminalShell(settings.integratedTerminalShell ?? { mode: "auto" });
```

When system info is Windows, load the options:

```ts
if (info.platform === "win32") {
  services.systemService
    .listIntegratedTerminalShells()
    .then(setIntegratedTerminalShellOptions)
    .catch(() => setIntegratedTerminalShellOptions([]));
}
```

Save handler:

```ts
const handleIntegratedTerminalShellChange = useCallback(
  async (selection: IntegratedTerminalShellSelection) => {
    await services.settingService.update({ integratedTerminalShell: selection });
    setIntegratedTerminalShell(selection);
  },
  [services.settingService],
);
```

- [x] **Step 3: settingsPageHelpers renders the dropdown**

Add a `SettingsRow` in the terminal settings group:

```tsx
{platform === "win32" ? (
  <SettingsRow
    label={intl.formatMessage({ id: "settings.integratedTerminalShell" })}
    description={intl.formatMessage({
      id: "settings.integratedTerminalShellDescription",
    })}
    control={
      <Select
        value={serializeIntegratedTerminalShellSelection(integratedTerminalShell)}
        onValueChange={(value) => {
          void onIntegratedTerminalShellChange(
            parseIntegratedTerminalShellSelection(value, integratedTerminalShellOptions),
          );
        }}
      >
        <SelectTrigger size="lg" className="w-[260px] min-w-0 justify-between">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">
            {intl.formatMessage({ id: "settings.integratedTerminalShell.auto" })}
          </SelectItem>
          {integratedTerminalShellOptions.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    }
  />
) : null}
```

Helper function:

```ts
function serializeIntegratedTerminalShellSelection(
  selection: IntegratedTerminalShellSelection,
): string {
  return selection.mode === "auto" ? "auto" : selection.id;
}

function parseIntegratedTerminalShellSelection(
  value: string,
  options: IntegratedTerminalShellOption[],
): IntegratedTerminalShellSelection {
  if (value === "auto") return { mode: "auto" };
  const option = options.find((candidate) => candidate.id === value);
  return option
    ? {
        dialect: option.dialect,
        id: option.id,
        label: option.label,
        mode: "shell",
        path: option.path,
      }
    : { mode: "auto" };
}
```

- [x] **Step 4: Add the i18n text**

`zh-CN.ts`：

```ts
"settings.integratedTerminalShell": "Integrated terminal shell",
"settings.integratedTerminalShellDescription": "The local shell used by the Bash tool on Windows. When Auto is selected, Git Bash is tried first, and it falls back to cmd.exe if not found.",
"settings.integratedTerminalShell.auto": "Auto-select",
```

`en-US.ts`：

```ts
"settings.integratedTerminalShell": "Integrated terminal shell",
"settings.integratedTerminalShellDescription": "The local shell used by the Bash tool on Windows. Auto tries Git Bash first and falls back to cmd.exe.",
"settings.integratedTerminalShell.auto": "Auto",
```

### Task 12: Map AppSettings to the Bash ExecutionRequest

**Files:**

- Modify: `packages/shared/src/forge-protocol/index.ts`
- Modify: `packages/services/src/spark-agent/sparkAgent.ts`
- Modify: `packages/services/src/spark-agent/sparkAgentService.ts`
- Modify: `packages/services/src/node.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/config.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
- Modify: `apps/spark-cli/packages/core/tests/bash-handler.test.ts`

- [x] **Step 1: protocol parameters carry the current AppSettings selection**

`session/create`, `session/resume` and `session/send` all carry
`integratedTerminalShell?: IntegratedTerminalShellSelection`. Before each request the Host-side
`sparkAgentService` reads `settingService.get().integratedTerminalShell`:

- When a specific shell is read: send `{ mode: "shell", ... }`.
- When `undefined` is read: send `{ mode: "auto" }`, to clear the old override of an existing runtime.
- When the old protocol's strict schema does not recognize the field, create/resume/send all strip it as an optional compat field and retry.

- [x] **Step 2: the bootstrap layer maps it to ExecutionShellOverride**

The mapping function lives in `apps/spark-cli/packages/bootstrap/src/forge-protocol/server-operations.ts`:

```ts
function integratedTerminalShellToExecutionOverride(
  selection: IntegratedTerminalShellSelection | undefined,
): ExecutionShellOverride | undefined {
  if (!selection || selection.mode === "auto") return undefined;
  return {
    dialect: selection.dialect,
    id: selection.id,
    label: selection.label,
    path: selection.path,
    source: "user-config",
  };
}
```

`createRecord()` injects `bashShellOverride` into the initial `runtimeConfig`. For an existing session,
`resume/send` update the current runtime through `record.app.runtime.updateConfig({ bashShellOverride })`;
`mode:auto` updates this field to `undefined`.

- [x] **Step 3: the core executor injects the Bash request by the current runtime config**

Core does not depend directly on `AppSettings` or UI/service types. `AgentRuntime` injects into the tool executor through
`getBashShellOverride: () => this.config.bashShellOverride`;
`bash.ts` consumes `context.bashShellOverride` only when creating the command:

```ts
const command: ExecutionCommand = {
  mode: "shell",
  command: input.command,
  shellProfile: "posix-bash",
  ...(context.bashShellOverride ? { shellOverride: context.bashShellOverride } : {}),
};
```

- [x] **Step 4: handler test**

New:

```ts
it("passes user-configured integrated terminal shell into Bash execution request", async () => {
  const execution = createMockExecutionPort();
  const handler = createBashHandler({
    execution,
    settings: {
      integratedTerminalShell: {
        dialect: "git-bash",
        id: "git-bash:C:\\Program Files\\Git\\bin\\bash.exe",
        label: "Git Bash",
        mode: "shell",
        path: "C:\\Program Files\\Git\\bin\\bash.exe",
      },
    },
  });

  await handler.execute({ command: "printf 'ok\\n'" }, createToolContext());

  expect(execution.run).toHaveBeenCalledWith(
    expect.objectContaining({
      command: expect.objectContaining({
        shellOverride: {
          dialect: "git-bash",
          id: "git-bash:C:\\Program Files\\Git\\bin\\bash.exe",
          label: "Git Bash",
          path: "C:\\Program Files\\Git\\bin\\bash.exe",
          source: "user-config",
        },
      }),
    }),
    expect.anything(),
  );
});
```

### Task 13: Phase 2 full verification

**Files:**

- No code files beyond previous tasks.

- [x] **Step 1: settings schema tests**

Run:

```bash
pnpm --filter @spark/shared test -- --run test/forgeEndpoint.test.ts
pnpm --filter @spark/services test -- --run test/settingService.test.ts test/systemService.test.ts
```

Expected: PASS.

- [x] **Step 2: UI settings tests**

Run:

```bash
pnpm --filter @spark/ui test -- --run test/settingsDataBaseDirControl.test.ts
```

Expected: PASS, or the new settings shell row test PASS.

- [x] **Step 3: core Bash tests**

Run:

```bash
pnpm --filter @spark/core test -- --run tests/bash-handler.test.ts
```

Expected: PASS.

- [x] **Step 4: repo-level checks**

Run:

```bash
pnpm lint
pnpm typecheck
```

Expected: PASS.

Current verification record:

- `pnpm lint` passed, keeping the repo's existing warnings.
- `pnpm typecheck` was run; the current branch is still blocked by existing errors such as missing `@spark/shared` exports, implicit any and TS6305 build output, and the first errors are not in the files changed by this Phase 2.
- `pnpm --filter @spark/bootstrap exec tsc --noEmit --pretty false` passed.
- `pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts -t "passes a configured Bash shell override to the execution adapter"` passed.
- `pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts` was run; there are still 2 existing claude-code-hint/image-related failures, and this Phase 2 does not handle those historical cases.

- [ ] **Step 5: Windows manual verification**

In a Windows + Git Bash environment:

1. Choose "Auto-select" on the settings page and run the Bash real-world prompt.
2. Choose "Git Bash" on the settings page and run the Bash real-world prompt.
3. Choose "CMD" on the settings page and run a Bash call that confirms the fallback behavior.
4. Clear back to "Auto-select" and confirm that after the setting is saved to disk it is still automatic on the next startup.

Expected:

- Both Auto-select and Git Bash can run Bash syntax.
- Choosing CMD does not make the process fail to start, and still takes the cmd dialect.
- The provider-visible `Bash` tool name and result shape do not change.
- Phone Web remote control does not create a separate agent runtime, and setting changes still take effect through the host service.

## Risk Table

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| Running the cmd wrapper in Git Bash | Would break all Windows foreground Bash | Phase 1 first makes cwd capture dialect-aware |
| The user-configured shell goes stale | After the user upgrades/uninstalls Git Bash the path may become invalid | When the override path is not executable, fall back to auto detection |
| Git Bash path conversion breaks UNC paths | The workspace path may become inaccessible | Add UNC conversion tests, and do not send WSL paths through Git Bash |
| A Windows user without Git Bash goes from working to failing | Would regress existing users | The resolver must silently fall back to `ComSpec ?? "cmd.exe"` |
| Generic shell hooks unexpectedly switch to Git Bash | Would break configured hooks/plugin commands | Takes effect only for `shellProfile === "posix-bash"` |
| `.cmd` / `.bat` argv mode regression | Windows package managers depend on shim handling | Do not touch the argv resolver, and run the `.cmd` tests |
| provider-visible path shape changes | The model might see `/c/...` instead of `C:\...` | Artifact/log paths in result content stay host Windows paths |
| WSL mixes into local workspace semantics | Read/Edit/artifact may point at the wrong filesystem | This plan does not enable a WSL fallback |
| Per-model prompt branch drift | The prompt may mention the wrong shell/search tool | This feature does not change the provider-visible tool pool, and does not change prompt branches |
| SettingsPage shows an invalid item on non-Windows | Would mislead macOS/Linux users | Phase 2 uses host `systemService.info().platform` to control display |
| Web remote misuses the browser platform | When a phone controls a Windows host it would judge wrongly | Phase 2 uses the platform and shell options returned by the host service |
| UI settings logic enters the adapter | Would make the adapter depend on the app/settings layer | Phase 1 accepts only `shellOverride`, and Phase 2 maps it at the handler/runtime dependency layer |

## Acceptance Criteria

### Phase 1

- On Windows with Git Bash installed, `Bash` can run Bash syntax: arrays, process substitution, `[[ ... ]]`, `pwd -P`.
- On Windows without Git Bash installed, `Bash` still uses `ComSpec ?? "cmd.exe"`, and shell resolution does not error.
- A valid externally injected `shellOverride` takes priority over auto detection.
- When the externally injected path is no longer valid, fall back to auto detection and the cmd fallback.
- The behavior of generic `mode: "shell"` without `shellProfile` is unchanged.
- Internal argv mode keeps resolving `.cmd` / `.bat` / `.exe` by the original logic.
- Foreground cwd persistence works under both Git Bash and the cmd fallback.
- A foreground failed command does not persist cwd.
- Background Bash does not capture cwd, and keeps writing the stdout/stderr log.
- No shell path environment variable or Windows startup gate is added.
- WSL is not treated as a local Bash fallback.

### Phase 2

- The Windows settings page shows the "Integrated terminal shell" dropdown, and non-Windows does not.
- The dropdown contains "Auto-select" and the supported shell options recognizable on the local machine.
- After the user chooses Git Bash, the Bash execution request carries `shellOverride`, and that shell is used with priority.
- After the user chooses "Auto-select", `shellOverride` is not carried, and the Phase 1 auto detection is used.
- Setting persistence goes through the AppSettings schema and settingService normalization.
- The UI text has zh-CN / en-US.
- desktop local and web remote still work through the same host setting/system service chain.
