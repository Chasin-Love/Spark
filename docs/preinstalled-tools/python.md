# Preinstalled tools: Python

For the general contract, see [Preinstalled tools](README.md). This document covers only Python's own source, contents, entry and calling method.

## Purpose

- Run Python scripts for the document plugins and provide the packages the plugins need.
- It does not take over the user's `python3` and `pip`. When the user runs `python3` in their own project, it is still the user's own Python.
- The plugins need Python 3.11 or later, for example the docx plugin's `scripts/document.py:34` uses `datetime.UTC`. The preinstalled 3.12 meets this.

## Source

- Interpreter: CPython 3.12.x `install_only_stripped` build from python-build-standalone. All six targets have native builds, including Windows arm64. The Linux build only requires glibc 2.17.
- At research time the candidate was release `20261026`, CPython 3.12.16. The final version follows the recipe.
- License: CPython is PSF-2.0. The `install_only` package carries only CPython's `LICENSE.txt`. The license texts of third-party libraries such as OpenSSL, SQLite, libffi and Tcl/Tk are taken from the `python/licenses/` directory of the full package of the same release and placed in the resource's `LICENSES/`.
- Packages: wheels officially published on PyPI, pinned by file SHA-256. No source packages, no compiling ourselves.
- macOS x64 `python-3.12.16-20261026-darwin-x64-r2` was produced on 2026-11-05. It was made with an x64 Node on an arm64 host under Rosetta, keeping the original platform/architecture checks; the highest minimum system requirement across 147 Mach-O files is 13.0. Four mismatched pip launcher templates each declare their source and digest file by file. The structure and the Rosetta run evidence are in [13](../issues/preinstalled-tools/13-other-platform-verification.md#macos-x64-资源补齐2026-11-05). This does not mean native Intel Mac acceptance is done.

## Preinstalled packages

| PyPI name                         | import name  | Plugins that use it                        |
| --------------------------------- | ------------ | ------------------------------------------ |
| openpyxl                          | `openpyxl`   | xlsx                                       |
| XlsxWriter                        | `xlsxwriter` | xlsx (env_check checks for it)             |
| defusedxml                        | `defusedxml` | docx, pptx                                 |
| python-docx                       | `docx`       | docx, pdf                                  |
| lxml                              | `lxml`       | docx, pdf                                  |
| reportlab                         | `reportlab`  | pdf                                        |
| pypdf                             | `pypdf`      | pdf                                        |
| pikepdf                           | `pikepdf`    | pdf                                        |
| pdfplumber (includes pdfminer.six) | `pdfplumber` | pdf, xlsx                                  |
| pypdfium2                         | `pypdfium2`  | pdf                                        |
| pdf2image                         | `pdf2image`  | pdf (it calls Poppler's `pdftoppm`)        |
| Pillow                            | `PIL`        | pdf, docx, xlsx                            |
| python-pptx                       | `pptx`       | pptx                                       |
| matplotlib                        | `matplotlib` | docx, xlsx, pdf                            |
| pandas                            | `pandas`     | xlsx, docx, pdf                            |
| numpy                             | `numpy`      | xlsx, docx, pdf                            |

The dependencies of these packages are pinned together by the lock file.

Packages that are not preinstalled:

| Package     | Reason                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| PyMuPDF     | Legal review did not pass                                                                                    |
| markitdown  | The plugins' main flows do not call it; through magika it brings in onnxruntime, about 164 MB                |
| adjustText  | Appears only in a comment example in `pdf/typesetting/charts.md`; it brings in scipy, about 112 MB           |
| pytesseract | Needs the tesseract program itself                                                                           |

When a plugin needs these packages, it installs them with the preinstalled Python in the original flow, and they go into the overlay (see below).

## Version pinning

- One lock file per platform, written into the recipe: `uv pip compile --python-platform <platform> --only-binary :all:`, with file hashes.
  - On macOS set `MACOSX_DEPLOYMENT_TARGET=13.0`, matching the lowest macOS version the desktop supports.
  - On Linux target manylinux_2_28, matching the desktop's GLIBC floor.
- For each platform take the newest version that satisfies the constraints above and has a wheel on that platform. Version differences between platforms are recorded in the recipe. Every platform runs the same plugin acceptance.
- Differences resolved on 2026-10-29 from PyPI official wheels under the macOS 13.0 / manylinux_2_28 constraints:
  - pikepdf: 8.13.0 on macOS arm64, 9.11.0 on macOS x64, 10.17.0 on the other targets. The 9.11.0 arm64 wheel is tagged for macOS 14.0 at minimum and the x64 wheel for 13.0, so the two architectures cannot be merged into "macOS uses 9.x". An actual Mach-O check found that the 8.14.0, 8.15.0 and 8.15.1 arm64 wheels, although tagged macOS 11, still contain libraries that require 14.0; every Mach-O in 8.13.0 requires at most 12.0, so that version is used.
  - cryptography: 48.0.1 on macOS x64, 46.0.3 on Windows arm64, 50.0.2 on the other targets.
  - The full pinned versions, each wheel's URL/digest and the per-platform differences are kept in the recipe and the lock files. A successful resolve does not mean the real binary or the run verification on that platform has passed.

## Resource contents

```text
versions/<resourceId>/
├─ python/                       preinstalled area: official interpreter and preinstalled packages
│   └─ lib/python3.12/EXTERNALLY-MANAGED   (on Windows python\Lib\EXTERNALLY-MANAGED)
├─ overlay/                      overlay: a virtual environment built at packaging time; extra packages the Agent installs are written here
│   └─ pyvenv.cfg                home points to the interpreter directory in python/
├─ zcode/constraints.txt         "name==version" for all preinstalled packages
├─ LICENSES/
└─ SOURCES.json
```

On top of the official build, the converter makes these changes:

- Delete the command scripts pip generated, for example `python/bin/pip3`, `python/bin/pdfplumber`, and on Windows `python\Scripts\*.exe`. These scripts hard-code the build machine's absolute path and break when the install directory changes. Also remove the entries of these deleted files from the matching `RECORD`, so that the digest of a leftover random staging shebang does not affect repeated builds; the records and digests of other files are kept. The interpreter itself is kept. Plugins always call with `-m module` or a script path.
- Put an `EXTERNALLY-MANAGED` marker in the standard library directory. pip and uv refuse to install packages directly into the preinstalled interpreter. This is only a guard: the user can bypass it with `--break-system-packages`; virtual environments are not affected by it.
- Delete directories named `tests` in the preinstalled area's site-packages, at any depth, for example `pandas/tests`, `numpy/_core/tests`, `matplotlib/tests`. These are tests shipped by the upstream packages; neither the plugins nor the run check import them.
  - Match only the exact directory name `tests`. Do not delete `test`, `testing`, `_testing` and similar directories: `numpy.testing`, `matplotlib.testing` and `pandas._testing` are public modules. Do not delete directories in the standard library or the overlay.
  - Delete before bytecode is compiled, so these files never produce pyc. Also remove the entries of the deleted files from the matching `RECORD`, the same way as when deleting command scripts.
  - The build record (`provenance.removedTests` in the resource description) lists each deleted directory (path relative to the resource root), file count and byte count, sorted by path. The record does not change when the same input is built again.
  - Impact: functions that run upstream tests, such as `numpy.test()` and `pandas.test()`, cannot be used. That is not a supported use.
  - Reason: Windows Defender real-time protection scans every newly written file, so the file count directly decides the unpack time of the first install (see [the unpack time record in 13](../issues/preinstalled-tools/13-other-platform-verification.md)). A check of `python-3.12.16-20261026-win32-x64-r1` on 2026-11-04 found only two references to `tests` outside the test directories, and neither affects running. `openpyxl/reader/excel.py` imports it inside a `try` and handles `ImportError`; `reportlab/platypus/tables.py` imports it only under `__main__`.
- After the wheels are installed, the test directories deleted and the overlay built, precompile bytecode for the whole of `python/` with `compileall --invalidation-mode unchecked-hash`, with `PYTHONHASHSEED=0` fixed at compile time, and strip the packaging path prefix with `-s <staging root>`. Compile parameters such as the interpreter and the optimization level are fixed; existing timestamp caches must also be converted to this mode, and may not be skipped because a cache already exists.
  - Generate only optimization level 0 caches (the `.cpython-312.pyc` the default run uses), and do not generate the `.opt-1.pyc` and `.opt-2.pyc` used by `-O` and `-OO`. Plugins, entries and run checks never run with `-O` or `-OO`, and do not set `PYTHONOPTIMIZE`.
  - If someone runs the preinstalled interpreter with `-O` or `-OO`, Python compiles at import time and writes the cache into the preinstalled area's `__pycache__`. That is not a supported use; PY-03 covers only the plugin main flows and `-m pip install`.
  - Reason: levels 0, 1 and 2 used to be generated, so the pyc count was 3 times the `.py` count. In `win32-x64-r1` the `.opt-1` and `.opt-2` caches were 9,538 files and 174 MB, 41% of all files.
- The hash mode does not depend on file times and is compatible with archives that use fixed times. The preinstalled area is read-only by contract, so source is no longer checked at import time; manually editing the preinstalled area's source may not take effect, and that is not a supported use.
- Packaging check: every compilable `.py` under `python/` has a matching `unchecked-hash` mode pyc. Files that fail to compile are recorded one by one with path and error reason, and such files do not block packaging; "compile was not run" or "check was not finished" may not be treated as a compile-failure exception. The staging root in the record is always written as `<staging>`, including the form escaped by the compiler's repr; the record does not contain this packaging's path, and does not change when the same input is built again.
- If a generated pyc still contains upstream path constants from the original source, check it by the `.pyc` format rule in the general spec: the original source's origin and digest are unchanged, the prefix exists in the source and is declared, and recompiling independently with the resource interpreter and the fixed parameters gives a byte-identical result. Only such a pyc needs a derivation proof; the path gate is not relaxed for other generated files.
- At run time do not set `PYTHONPYCACHEPREFIX` or `PYTHONDONTWRITEBYTECODE`. Caches of packages newly installed in the overlay are generated in the overlay as usual, the plugin scripts' caches are written in the plugin directory as usual, and no new cache directory or run-time environment contract is added.
- Directory permissions are not changed.

Fixed input of macOS arm64 was checked on 2026-10-29: the original pip 26.2.2 carries `t32.exe`, `w32.exe`, `t64.exe`, `w64.exe`, `t64-arm.exe` and `w64-arm.exe` inside `python/lib/python3.12/site-packages/pip/_vendor/distlib/`. Its code reads the template bytes only when generating Windows command scripts, and never executes these original templates directly. The recipe records the exact path, SHA-256, verified input source and purpose for the four non-arm64 templates; the two templates that already match the architecture are not listed as exceptions. Other platforms must check their own input before declaring, and may not copy this list.

## Overlay

Extra packages the Agent installs go into the overlay and are not written into the preinstalled area. This way newly installed packages cannot change the versions of preinstalled packages. The overlay is inside the version directory, handled together with the version on upgrade and deletion, and needs no extra directory or install step.

The overlay is built at packaging time:

1. Create a virtual environment `overlay/` with the preinstalled interpreter, with the arguments `--system-site-packages --without-pip`. The overlay borrows the pip of the preinstalled area.
2. On POSIX, change links such as `overlay/bin/python` into relative links pointing to `../../python/bin/python3.12`. Delete scripts that are not needed, such as `activate`.
3. Replace the build machine's absolute path in `pyvenv.cfg` with a placeholder, and declare it in `text` mode in the manifest's `rewrite`. At install time the general rewrite step replaces the placeholder with the real version directory.

Pin the versions of preinstalled packages: the entry sets `PIP_CONSTRAINT=${INSTALL_DIR_URL}/zcode/constraints.txt`. A file URL is used instead of a path in a pip config file, because pip splits the constraint path on whitespace and a user directory with spaces (common on Windows) would fail; the spaces in a file URL are already encoded.

Effect:

```text
Module lookup order of zcode-python
1. The plugin's own directory (sys.path.insert, PYTHONPATH)
2. The preinstalled interpreter's standard library
3. The overlay's site-packages   ← extra packages the Agent installed
4. The preinstalled area's site-packages   ← preinstalled packages

zcode-python -m pip install X
  → pip comes from the preinstalled area, the package is written to the overlay
  → the constraints file pins the preinstalled package versions: when X needs a different version, the install errors out and does not overwrite the preinstalled package
```

- After a Python resource upgrade, the new version comes with a new empty overlay; the old overlay is deleted together with the old version. Extra packages must be installed again through the plugin flow.
- Deleting Python deletes the overlay too. The confirmation dialog adds Python's own text "Python packages the Agent installed will also be deleted." (the dialog text itself is the Chinese string "Agent 额外安装的 Python 包也会删除。"). Turning the switch off does not delete the overlay.
- The occupied size shown on the card comes from the manifest and does not include packages installed later in the overlay.

## Entry

- Entry name `zcode-python`, a dedicated entry.
- Target: `overlay/bin/python`, on Windows `overlay/Scripts/python.exe`.
- Environment:
  - Set `PYTHONNOUSERSITE=1`. Without it, packages the user installed in `~/.local` come before the preinstalled packages and override the preinstalled versions.
  - Set `PIP_CONSTRAINT`, see "Overlay".
  - Clear `PYTHONHOME`. When this variable exists in the user's environment, the preinstalled interpreter cannot start.
  - Leave `PYTHONPATH` unchanged, because plugins set it per command.

## Run check

- `zcode-python -c "import openpyxl, xlsxwriter, defusedxml, docx, lxml, reportlab, pypdf, pikepdf, pdfplumber, pypdfium2, pdf2image, PIL, pptx, matplotlib, pandas, numpy; print('zcode-python-ok')"`, and the output must contain `zcode-python-ok`. Timeout 180 seconds: the first import loads many newly written extension libraries, and the first check on macOS took about 45 to 63 seconds in measurement (see the run-check step of the general spec), so the original 60 seconds left no margin.
- `zcode-python -m pip --version`, and the output must contain `pip`. Timeout 30 seconds.

## Plugin calling rules

- Run a script: `"$(command -v zcode-python || command -v python3)" "$XLSX_SKILL_DIR/xlsx.py" ...`
- Install packages: `"$(command -v zcode-python || command -v python3)" -m pip install ...`
- Bash setup and env_check scripts resolve `PY="$(command -v zcode-python || command -v python3)"` once at the start, and later Python checks, package checks and `pip install` all use `$PY`.
- PowerShell scripts first look up with `Get-Command zcode-python -ErrorAction SilentlyContinue`, and only if not found use the existing `py`, `python3`, `python` selection logic.
  - Native examples in the documents explicitly marked as PowerShell use the same `Get-Command` selection rule and the call operator `&`; Bash examples use the `command -v` expression above. Both choose the system interpreter only when the entry does not exist, and do not fall back automatically based on run results.
- Places in plugin Python code that use `sys.executable -m pip install` are not changed, for example env.fix and the pypdf auto install in `pdf.py`. When running under `zcode-python`, `sys.executable` is the overlay's interpreter, and packages are installed into the overlay.
- The engineering gate checks the skills and scripts of the four document plugins: apart from the expressions above, no bare `python` or `python3` call may appear.
  - Check Markdown command examples, script commands and the call hints in script output: an interpreter followed by options, a script path or arguments, or appearing in a shell command position, counts as a call; a bare `pip install` is likewise changed to the chosen interpreter's `-m pip install`. Directly executing a `.py` script path with arguments in a command position (for example `"$XLSX_SKILL_DIR/xlsx.py" pivot`) also counts as a call, because it falls through the shebang to the system `python3`.
  - Language names in ordinary prose, package names such as `python-docx`, language markers of code fences, Python shebangs and Python dictionary keys do not count as calls. A shebang only declares the script format, and plugins still start scripts through the expressions above.
  - PowerShell's candidate list of system interpreters is kept, but used only when `zcode-python` is not found; `sys.executable` calls inside Python are kept.
- For remote, standalone CLI and when the switch is off, the expression falls through to `python3`, with the same behavior as now. When the system Python is below 3.11 or lacks packages, handle it per setup.md.

## When something goes wrong

"Something goes wrong" includes:

- Installing a package with `zcode-python` fails: the package does not exist on this platform, it conflicts with the version of a preinstalled package, or the network fails.
- `zcode-python` itself cannot run.

Errors of the script itself do not count, for example a problem in the document content.

```text
Something goes wrong → the Agent stops this step → explains the failure reason → lets the user choose:
  a) Use the user's own python3 for this step only; when a package is missing, install it into the user's own Python
  b) Turn off the Python switch in "Help → Preinstalled tools", and use the user's own Python from then on
```

The Agent does not fall back automatically. A fallback may need to install packages into the user's own Python, which changes the environment on the user's computer. Each plugin's setup.md states this rule.

## Size (measured on macOS arm64)

- Resource: `python-3.12.16-20261026-darwin-arm64-r2`.
- Download archive: **115169488 bytes**; manifest install bytes: **311814470 bytes**.
- The install bytes are measured on the unpacked archive content, not file system allocated space. Packages installed later into the Python overlay are not counted. The actual size on other platforms follows each resource's manifest.
- Compared with `-r1` before trimming: the download archive dropped from 173350995 bytes to 115169488 bytes, install bytes from 544706594 bytes to 311814470 bytes, and archive entries from 23,325 to 10,339 (see [the macOS arm64 record in 15](../issues/preinstalled-tools/15-python-resource-trim.md#macos-arm64-记录)).
- Measured on Windows x64 `python-3.12.16-20261026-win32-x64-r2`: download archive **104928844 bytes**, manifest install bytes **285738435 bytes**. Compared with `-r1`, regular files dropped from 23,286 to 10,513, the download archive from 163392376 bytes to 104928844 bytes, and install bytes from 519876327 bytes to 285738435 bytes (see [the Windows x64 record in 15](../issues/preinstalled-tools/15-python-resource-trim.md#windows-x64-记录)).

## macOS signing

- The python-build-standalone binaries carry only an ad-hoc signature. Apple Silicon only requires the signature to be valid, so an ad-hoc signature is enough.
- The preinstall process writes files with Node, and the files carry no quarantine attribute, so Gatekeeper is not triggered (inference).
- Keep the upstream signature and do not re-sign in the packaging pipeline. It must be confirmed on real macOS 13 and 15 machines that no dialog appears. No evidence was found on whether enterprise MDM or security software blocks ad-hoc signed programs, and acceptance must cover it too.

## Windows signing

- `windowsSigning` is `zcode`, see [Windows signing](README.md#windows-signing) in the general spec for the rules.
- Checked `python-3.12.16-20261026-win32-x64-r2` on 2026-11-04: 163 PE files. 10 already have a valid signature (5 from Python Software Foundation, 5 from Microsoft) and are kept unchanged. 153 have no signature: 131 `.pyd`, 10 `.dll`, 12 `.exe`.
- The 6 pip launcher templates are excluded: `t32.exe`, `t64.exe`, `t64-arm.exe`, `w32.exe`, `w64.exe`, `w64-arm.exe` under `python/Lib/site-packages/pip/_vendor/distlib/`. When pip generates a command launcher, it copies the template and appends the script to the end of the file, which invalidates the signature.
- 147 files are signed, including `python.exe`, `pythonw.exe`, `python312.dll`, the extensions under `DLLs/`, the `.pyd` and bundled DLLs in site-packages, and the `python.exe` and `pythonw.exe` under `overlay/Scripts/` and `Lib/venv/scripts/nt/`. venv copies these two files as they are, and the signature stays valid.
- Packages the Agent installs later into the overlay are unsigned, see the general spec.

## Acceptance

| ID    | Preconditions and operation                                                          | What must be observed                                                                                                                                                                     |
| ----- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PY-01 | Python is ready, and each of the four plugins runs one Python-dependent main flow    | All run with `zcode-python`; preinstalled packages can be imported; the docx directory script, the pdf reportlab flow, the xlsx scan after recalculation and the pptx python-pptx check all succeed |
| PY-02 | Turn the Python switch off, then on again                                            | After it is turned off the expression falls through to the user's `python3`; after it is turned on it is restored                                                                        |
| PY-03 | Run a plugin main flow, and install a package that is not preinstalled with `zcode-python -m pip install` | The package is in the overlay; the preinstalled area gets no new files and the digests of existing files do not change; the next call can import it; a precompile omission may not be ignored |
| PY-04 | Install a package that requires a different version of a preinstalled package        | pip fails because of the constraint; the preinstalled package is unchanged; the Agent handles it per "When something goes wrong"                                                          |
| PY-05 | Run `python/bin/python3 -m pip install` directly with the preinstalled interpreter   | Rejected by `EXTERNALLY-MANAGED`                                                                                                                                                          |
| PY-06 | The user's `~/.local` has another version of numpy installed                         | `zcode-python` imports the preinstalled numpy                                                                                                                                             |
| PY-07 | Python upgrades to a new `resourceId`                                                | The new version's overlay is empty; the old version (with its old overlay) is deleted at the next startup                                                                                 |
| PY-08 | Delete Python                                                                        | The confirmation dialog has the overlay notice; the overlay is deleted with the version directory                                                                                         |
| PY-09 | The install directory path contains spaces and Chinese characters                    | After the rewrite `zcode-python` runs; `-m pip install` writes into the overlay, and the constraint takes effect                                                                          |
| PY-10 | First run on real macOS 13 and 15 machines (manual)                                  | No Gatekeeper or security software dialog                                                                                                                                                 |
| PY-11 | Real Windows machine (manual)                                                        | The overlay works after the `pyvenv.cfg` rewrite; the constraint takes effect; the entry shim passes arguments correctly                                                                  |
| PY-12 | Inspect a newly built resource                                                       | The preinstalled area's site-packages has no `tests` directories; there are no `.opt-1.pyc` and `.opt-2.pyc`; the run check and PY-01 pass                                                |

Points that need real measurement to confirm:

- Whether the virtual environment runs correctly on the three systems after the `pyvenv.cfg` rewrite; whether POSIX relative links are resolved correctly.
- Whether a virtual environment created with `--without-pip` can borrow the preinstalled area's pip to install packages into the overlay.
- Whether `PIP_CONSTRAINT` with a file URL takes effect for all install commands.
- `PIP_CONSTRAINT` is inherited by child processes started by `zcode-python`. If a plugin script calls another Python's pip inside it, the constraint also applies to that. The install code of existing plugins all uses `sys.executable`, so they are not affected.
