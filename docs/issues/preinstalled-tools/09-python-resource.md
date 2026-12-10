# 09 - Python resource

Status: done

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## What to build

Produce an installable Python resource. Once installed, `zcode-python` runs every preinstalled package the document plugins need. Packages the Agent installs separately go into the add-on area and never modify the preinstalled packages. Rules are in the [Python spec](../../preinstalled-tools/python.md).

- **Converter**:
  - The interpreter uses python-build-standalone's 3.12 `install_only_stripped`. Third-party licenses are taken from the full package of the same release.
  - Preinstalled packages use wheels only. Generate a hashed lockfile per platform and write it into the recipe. macOS targets 13.0, Linux targets manylinux_2_28.
  - The package manifest follows the spec and excludes PyMuPDF, markitdown, adjustText, and pytesseract.
  - Delete pip-generated command scripts, place an `EXTERNALLY-MANAGED` marker, and generate `zcode/constraints.txt`.
  - Build the add-on area during packaging:
    - Create the virtualenv with `--system-site-packages --without-pip`.
    - On POSIX, change links to relative links.
    - Replace build-machine paths in `pyvenv.cfg` with placeholders, and declare `rewrite` in `text` mode.
  - The `zcode-python` entry's target and environment: `PYTHONNOUSERSITE=1`; `PIP_CONSTRAINT` set to the constraints file's file URL; `PYTHONHOME` cleared. Plus two runtime checks.
  - Once wheels and the add-on area are ready, precompile the full `python/` tree to `unchecked-hash`-mode bytecode, strip the staging path prefix, and convert existing timestamp caches to that mode. Check that every compilable `.py` has a corresponding cache; compilation failures are recorded per file with their reason and never block packaging. Runtime adds no `PYTHONPYCACHEPREFIX` or `PYTHONDONTWRITEBYTECODE`, and the add-on area's and plugins' own caching stays unchanged.
  - Pin compile-time `PYTHONHASHSEED=0`, the resource interpreter, the optimization level, and other params. Generated pyc files containing declared upstream paths are independently recompiled per the common-layer `.pyc` format check, verifying the original source origin, digest, prefix, and full artifact bytes; no generic derivation framework is added, and other path gates are unchanged.
  - Generate `LICENSES/` and `SOURCES.json`.
- **Outputs**:
  - Produce the macOS arm64 resource on this machine.
  - Generate lockfiles for the other five targets, produce what can be produced, and run structural checks.
- **Dialog**: Python's delete confirmation adds one sentence, "Python packages the Agent installed separately will also be deleted.", in both Chinese and English.

## Acceptance criteria

- [x] After loopback install of the macOS arm64 resource, both runtime checks pass.
- [x] Run a plugin main flow and install a non-preinstalled package with `zcode-python -m pip install`: the package goes into the add-on area, the preinstalled area gains no files and its existing file digests stay unchanged, and the next call can import that package (PY-03).
- [x] Every compilable preinstalled `.py` has an `unchecked-hash` cache; failed files and reasons are logged; caches contain no packaging-machine paths, stay valid after fixing the archive time, and repeated builds produce identical results.
- [x] Each rejection case of the `.pyc` format exception has a failing test first: source without that prefix, source modified, different compile params producing different recompiled bytes, pyc containing this build's path, other generated files containing upstream paths. Only generated pyc files needing this exemption are audited; on mismatch, list the files and fail, never falling back to a blanket allow.
- [x] Installing a package conflicting with a preinstalled version: pip fails on the constraints, and the preinstalled packages are unchanged (PY-04).
- [x] Installing a package directly with the preinstalled interpreter is rejected by `EXTERNALLY-MANAGED` (PY-05).
- [x] With another numpy version in the user's `~/.local`, the preinstalled version is still what gets imported (PY-06).
- [x] When deleting Python, the confirmation shows the add-on area notice, and the add-on area is deleted together with the version directory (PY-08).
- [x] With spaces and Chinese in the install path, both running and installing work, and the constraints take effect (PY-09).
- [x] All packaging checks pass; version differences between the per-platform lockfiles are recorded in the recipe.

## Blocked by

- [06 - Path rewriting and re-signing on install](06-install-rewrite-and-resign.md)
- [07 - Packaging common layer and LibreOffice resource reproduction](07-packaging-common-and-libreoffice.md)

## Verification

- Affected engineering tests; root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`.
- Loopback install is done via a desktop E2E candidate or a repeatable local script. Upgrade scenario PY-07 and plugin main-flow scenarios PY-01 and PY-02 are verified by [12](12-macos-arm64-full-chain.md).

## Comments

- Implementation commit: `1ee83ae6810c3e86212dcf029a2ac9f9cd76cb1b` (Python converter, six-platform locks and recipes, full bytecode precompile, common pyc audit, deletion note, and pending desktop candidate). The common fixes split out of this ticket are `eaaafdcfb1bdd654e270be21675b22b218b1d30d` (same-prefix source as the fallback) and `bdc934420fbc3f733dc22886391bfbc039a64dc1` (PBS's + and conda's \_ safe filenames); both were reused after intersection into branches. The starting HEAD is `55717ec63b31987065ab57467b051847566a6d5e`, with the freshness check executed; before the implementation commit it matched the integration tip `bdc934420fbc3f733dc22886391bfbc039a64dc1`.
- Executed: `pnpm test:engineering scripts/preinstalled-tools`, 16 files and 127 items pass; root `pnpm typecheck`, `pnpm lint` (172 existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations) pass; desktop `typecheck:e2e`, this candidate's `e2e:fixture:check`, format, diff, and this ticket's doc-link checks pass. The engineering regression went red then green, covering the full package set, wheel/hash/platform constraints, the relative add-on area, the five pyc rejection cases, caches after the pinned time, path boundaries, and invalid RECORD entries.
- The PBS 3.12.16 / 20261026 runtime and full package were checked against pinned SHA-256, and the official release workflow identity was verified via the public bundle's `gh attestation verify`; wheels are checked against recipe-pinned digests, never calling a digest a signature. Licenses come from the full package metadata and the original wheels, and the resource generates `LICENSES/` and `SOURCES.json`. macOS arm64's 4 mismatched distlib PE templates are declared by exact path, digest, source, and purpose; other platforms did not copy this exception.
- The local resource `python-3.12.16-20261026-darwin-arm64-r1` built identically twice in full: archive **173350995 bytes**, SHA-256 **`40af8ac9b17f3e5662532e06b92b865846846d9292e0d9437a9941c640db9750`**, installed content 544706594 bytes. All build gates pass; the 147 Mach-O binaries' max min-system requirement is 13.0. pikepdf 8.14.0, 8.15.0, 8.15.1 actually require 14.0 and were not adopted; 8.13.0's Mach-O binaries all require at most 12.0.
- All 4,730 preinstalled sources compiled into 14,190 unchecked-hash caches at optimization levels 0/1/2, with 0 compilation failures. Generated pyc files never masquerade as original upstream files; when an upstream-prefix exception is needed, the resource interpreter recompiles independently and the full bytes are verified. Real runs do not inherit `-B` or cache variables; the entry's `dont_write_bytecode=false` and `pycache_prefix=null` were verified. After pinning the archive time, default and `-O` / `-OO` imports succeed, and exception tracebacks point at the actually installed sources.
- A real Electron utilityProcess installed from loopback into a directory containing Chinese and spaces, reached ready after one HTTP request, and passed both runtime checks. Document read/write, encryption, and rendering were executed through the real entry; plus the repo's unmodified docx directory script (2 inserts), xlsx recalculation and scan (managed LibreOffice 26.8.1.1, cache value 9, 0 exceptions), the PDF palette/ReportLab route, and python-pptx checks.
- Executed PY-04 through 06 and 09: a version conflict with an actually available candidate wheel produced ResolutionImpossible from the constraints; installing directly into the base interpreter gave a clear externally-managed-environment; the simulated numpy in user site has a base-interpreter positive control, while the entry still imports the preinstalled 2.5.4; add-on-area install and constraints both work in the Chinese-and-spaces path.
- PY-08 desktop candidate final 1/1 pass: Chinese and English x light and dark themes, and the 760-pixel narrow-window notice are all readable; the importable add-on packages, version directory, and entry all disappear once deletion completes. The candidate stays in manual-review/pending, not promoted. The first round asserted the directory deleted too early when the not-installed state appeared; per the owner's deletion order it changed to checking after the existing command receipt, without changing product timing or masking failure with a sleep.
- Kept evidence of the initial 209 new caches, upstream default/diagnostic paths, the doc-URL scan false positive, pikepdf's minimum system version, and random shebangs left in RECORD digests causing repeated archives to differ. Also kept the first-round E2E failure and the failure of the verification fixture missing the PDF shared launcher copy; both re-verified after the corresponding fixes. Original failure logs are not overwritten.
- All six platforms have wheel-only hashed lockfiles and recipes generated, with lock digests, package names/versions, and selected wheel digests verified; version differences are recorded in the recipe. **The other five platforms did not build actual resources and had no corresponding binary-structure or runtime verification**, since the local converter requires a matching native build host; lock resolution or recipe existence is never treated as a platform pass. macOS 13/15 real-machine first launch, Gatekeeper/MDM, security software, Windows entry, and real user-directory scenarios are unverified and handed to 13. Agent selection expressions, switch fallback, upgrade, and the full five-tool chain go to 12; this ticket changed no CLI product code and ran no CLI standalone typecheck/lint/tests. No legal conclusion, CDN upload, or official catalog release; 01/14 not implemented.
- Outside the repo, this `09/` artifacts directory keeps `delivery.json`, `reproducibility-final.json`, `resources/mac-first-final/`, `resources/mac-repeat-final/`, `loopback-final/result.json`, `installed-verification-final/result.json`, `plugin-main-final/result.json`, `e2e-delete-receipt/`, `pikepdf-candidates/`, and `logs/`. The build description's `validation.runtime: not-run` keeps its meaning of "the builder only records structural validation", with real run evidence saved separately.
- 2026-11-04: the rules for bytecode optimization levels and test directories were revised by [15](15-python-resource-trim.md): only level-0 bytecode is compiled, and `tests` directories in site-packages are deleted. The 0/1/2-level records and the `-O` / `-OO` import verification above are `-r1` historical results.
