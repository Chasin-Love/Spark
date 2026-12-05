# 08 — Document plugins switch to the preinstalled Python

Status: done

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## What to build

When the four document plugins run Python scripts and install Python packages, they look for `zcode-python` first, falling back to `python3`. There is no preinstalled Python yet, so behavior matches the past. Once the Python resource is ready, the plugins need no further change. Rules: see the [Python spec](../../preinstalled-tools/python.md#plugin-calling-rules).

- **Documentation**: Python invocations in SKILL.md, routes, references and other docs are uniformly written as `"$(command -v zcode-python || command -v python3)"`. Script runs, `-m pip install` and the unified entry startup all change.
- **Scripts**:
  - Bash setup and env_check scripts resolve `PY` once at the top, using `$PY` for everything after.
  - PowerShell scripts look for `zcode-python` first, falling back to the original selection logic.
  - Places in Python code that install packages with `sys.executable` are unchanged.
- **Failure rules**: each plugin's setup.md spells out what to do when the preinstalled Python fails: the Agent explains the cause first, then lets the user choose to use their own Python for that step, or to turn off the Python switch. No automatic fallback.
- **Engineering gate**: in the four plugins' skills and scripts, no bare `python` or `python3` invocation may appear beyond the expression above. The gate rule must spell out how commands are told apart from plain text.
- **Versions**: all four plugins bump, keeping every version number consistent.

## Acceptance criteria

- [x] The gate passes; a case with a deliberately added bare invocation is rejected by the gate.
- [x] CLI tests (at least one representative command per plugin, including env_check):
  - With no `zcode-python` on PATH, commands use `python3`.
  - After planting a fake `zcode-python` entry, the next command uses it.
- [x] The unified entry starts with the new form, and 02's unified-entry regression tests still pass.
- [x] The plugin content packaged for remote and standalone CLI matches desktop, with behavior unchanged.

## Blocked by

- [02 — The Agent uses LibreOffice through a fixed entry directory](02-agent-bin-entry-libreoffice.md)

## Verification

- CLI: `pnpm --dir apps/spark-cli typecheck`, `lint`, and the affected packages' tests, including plugin packaging and SEA asset tests.
- Root `pnpm lint` and the affected engineering tests.

## Comments

- 2026-10-29: implementation commit `de9e495df942f296ae9e07a228ed3950419e1d1f`. The four plugins' Bash commands, setup/env_check and invocation hints all prefer `zcode-python`; the native PowerShell examples and scripts choose via `Get-Command`. Python failure recovery guidance and the corresponding Skill pointers were filled in. documents/presentations/spreadsheets bumped to `0.2.6`, pdf to `0.2.7`, with package, plugin manifest, desktop seed and SEA seed versions consistent.
- Ran and passed: root `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations); `pnpm test:engineering scripts/check-document-python.test.ts scripts/check-document-libreoffice.test.ts` (8 tests); CLI `typecheck`, `lint` (71 pre-existing warnings, plus 9 verbatim upstream line-count diagnostics accepted, 0 errors). The two CLI checks ran at the repo root as `PATH="$PWD/node_modules/.bin:$PATH" pnpm --dir apps/spark-cli <command>`, filling in the hoisted Turbo command lookup path.
- CLI regression: `pnpm --dir apps/spark-cli --filter @spark/adapters exec vitest run tests/document-python-entry.test.ts tests/preinstalled-tools.test.ts tests/libreoffice-entry.test.ts` (16 tests); `pnpm --dir apps/spark-cli --filter @spark/bootstrap exec vitest run tests/plugins.test.ts` (48 tests); `node --test apps/spark-cli/packages/cli/tests/sea-official-plugin-assets.test.mjs apps/spark-cli/packages/cli/tests/build-sea.test.mjs` (45 tests). The four plugins' real Bash commands and the three env_checks all cover using the system interpreter first, using the preinstalled entry on the next command after adding it, and never auto-switching to the system interpreter when the entry fails to run; 02's unified-entry regression still passes.
- The engineering gate is wired into root `pnpm lint`. Fail-first, pass-later evidence is kept: old commands in the dist directory, a deliberately added bare invocation, a quoted bare interpreter, Markdown table escaping, and plugin version inconsistency. Python AST, Bash syntax, the four Skills' metadata and new recovery links, the PowerShell code fence syntax kinds, and `git diff --check` were all reviewed; the open-source word check found 0.
- Environment and failure record: two offline frozen installs in the new worktree reported ENOENT at the hoisted vite/esbuild rename stage; the lockfile was not modified, and the installed dependencies can run the checks. CLI typecheck never started the first time because Turbo was not on PATH; it passed after the command path was filled in. Plugin discovery and the SEA regression initially lacked the new worktree's build artifacts; after adding the model-option-map, node-repl-host, four document plugin, browser-use and zcode-site artifacts, all passed. The raw failure and success logs are kept in the standalone `preinstalled-tools-generic-20261029/08` verification artifacts, with first results unrewritten.
- Unverified: native Windows PowerShell/cmd execution is left to 13; the real preinstalled Python, package installation and the document main flow are left to 09 and 12. This ticket ran no desktop E2E, downloaded no real resources and ran no user-environment dependency installation; the command selection boundary was verified with a controlled interpreter stand-in.

- 2026-10-30 review correction (`513191aa4a2`): when neither Python source exists, the three plugins' 9 Bash setup/env_check entries and 3 PowerShell setups give the desktop preinstall hint and return failure before any network or install action. The four Skills' entries explain the no-interpreter branch first; setup.md keeps the manual system-install path after the user chooses, continuing once an interpreter is visible, and never requires removing the desktop environment variables. presentations has no standalone setup script, so the manual steps were filled into its docs. Without the desktop variables, the original guidance applies. documents/presentations/spreadsheets are `0.2.7`, pdf is `0.2.8`, with package, manifest, official definition and SEA seed consistent.
- This round's red-green and run evidence: the 9 desktop-missing branches failed first, then passed; the CLI shell cases include 9 unmanaged branches and 3 recovery scenarios after sourcing/manual install, 28 passed. Affected adapters total 37, bootstrap plugins 48, SEA 45 passed; the engineering gate plus conda/catalog total 31 passed. Separately, Bash actually ran 18 times under isolated PATH/HOME with full output kept; no host Python was moved or uninstalled, and no real resources were downloaded or installed.
- This round's root `typecheck`, `lint`, architecture check and CLI `typecheck`, `lint` passed; root has 172 pre-existing warnings, CLI 71 pre-existing warnings, both 0 errors. Of CLI typecheck's 33 tasks, 27 hit cache and 6 actually ran. Bash syntax, Skill metadata and the new doc links, the PowerShell precheck branches and UTF-8 BOM were reviewed. Native Windows PowerShell/cmd, other platforms, desktop replay and the real-document full chain were not rerun this round; existing historical results keep their original scope, with no expanded claims.
