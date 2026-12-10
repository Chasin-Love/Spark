# 07 — Packaging Common Layer and LibreOffice Resource Reproduction

Status: done

## Parent

[Preinstalled Tools](../../preinstalled-tools/README.md)

## What to build

The packaging tooling is split in two: a common layer, and one converter per tool. The LibreOffice converter migrates to the new structure, emits resource descriptors in the new schema, and reproduces installable macOS arm64 resources on this machine. Once done, adding a tool only requires writing its own converter and recipe. Rules: see [Resource Production and Publishing](../../preinstalled-tools/README.md#resource-building-and-release) in the spec.

- **The common layer** includes:
  - archiving, digests, resource descriptors and the publish command;
  - binary structure checks (Mach-O, ELF, PE);
  - license and source aggregation;
  - build-prefix scanning;
  - archive identity files.
- **Packaging checks** (each gets a failing case first, then implementation):
  - The identity file matches the recipe. This check used to run at runtime; it now moves to packaging.
  - The Mach-O minimum system version is no higher than 13.0.
  - The GLIBC required by ELF is no higher than 2.28. This check already exists and moves into the common layer.
  - The PE architecture matches `binaryArch`. Upstream data files or launcher templates that will not be loaded for execution may declare per-file architecture exceptions under the generic spec: exact relative path, SHA-256, source and purpose, no wildcards; the file must be byte-identical to the one in the verified source (official signature or recipe-pinned digest), and only architecture consistency is exempted.
  - Entry targets, run-check targets, `rewrite` targets and dependency libraries reachable from an entry import table cannot be exempted; if a declared path does not exist, the digest changes, or the file does not need an exception, production fails. Dynamic-loading usage cannot be fully proven by import tables, so declarations still need review.
  - No path of this packaging environment appears in the resources, including staging, temp directories, cache directories, the user home and the username.
  - Known relocation placeholders may appear only in files that declare `rewrite`.
  - Upstream diagnostic build paths are exempted only by prefixes and sources explicitly declared in the recipe, and the file must be byte-identical to the upstream file in the verified source (official signature or recipe-pinned digest). Files generated or added during packaging do not qualify; this-packaging-environment paths and undeclared relocation placeholders are always rejected. This is a generic rule, with no per-tool-name branching.
  - Static scanning does not prove the runtime is independent of build paths; the run check and the acceptance on install paths with spaces and Chinese prove relocatable execution.
  - The resource root has `LICENSES/` and `SOURCES.json`.
  - Required files are complete; repeated production gives identical results.
- **Publish command**: accepts only `downloadUrlsByRegion` and outputs a catalog entry.
- **LibreOffice converter**:
  - Emits `entries` (`zcode-soffice`, with macOS arguments and environment), `runtimeChecks`, `platforms` and `binaryArch`, and aggregates `LICENSES/` and `SOURCES.json`.
  - Migrates the existing recipe, bumping the `resourceId` revision by one.
- **Output**:
  - Reproduce the macOS arm64 resource on this machine.
  - Reproduce the other four existing targets under the new rules and run the structure checks. If local network or time runs out, record the targets not produced in Comments and hand them to [13](13-other-platform-verification.md).

## Acceptance criteria

- [x] Every packaging check has an engineering test, failing first and then passing. The old LibreOffice packaging tests all pass after migration.
- [x] Every rejection case of the architecture exception has a failing case: declaring an entry target, run-check target, `rewrite` target or import-table-reachable dependency as an exception; digest mismatch; nonexistent path; file needing no exception; and using wildcards. An unverified source or bytes differing from the source file also cannot pass; the license, source, path and relocation gates still apply.
- [x] A recipe upstream-path exemption takes effect only when the prefix, verified source and original-file byte identity all hold; writing an upstream path into a packaging-generated file is rejected by the gate.
- [x] Writing a this-packaging-environment path into any file is rejected by the gate, not waived by an upstream-path exemption; a known relocation placeholder in a file not declaring `rewrite` is likewise rejected.
- [x] The new macOS arm64 resource was produced twice with identical archive digests; after installation by the preinstall process over a local loopback, the `zcode-soffice` run check passed and the app signature is valid.
- [x] The resource root has `LICENSES/` and `SOURCES.json`, covering LibreOffice and the bundled fonts; the Windows resource also covers the VC++ runtime.
- [x] The publish command rejects explicit download lists, empty groups and illegal URLs.
- [x] The production status of the remaining targets is recorded in the Comments of this ticket; targets never run are marked not-run.

## Blocked by

- [03 — Multi-Tool Contract, Serial Preparation and Per-Tool Deletion](03-multi-tool-contract-and-queue.md)

## Verification

- Affected engineering tests, and update the engineering test file list.
- Root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`.
- If the new packaging scripts belong to the internal release flow, add them to the open-source export exclusion list.

## Comments

### 2026-10-29 — Implementation and Verification

- Implementation commit: `3736ad2c379185bf962303d70356a4c40000ddf9` (`feat(build): share preinstalled resource packaging`). Supplementary commit for the Linux x64 verified-upstream declarations and template list: `b540ff7d7a5783084c0b4345fe732c77fad4cdf5`. Work started from the integration branch, starting HEAD `b7df781073217440c6e5105a0c10d236219d463d`, with the baseline freshness check done; synced to `5220b8a4c30bb941e61358506c19ec2aa16c664b` before committing.
- The common layer is at `scripts/preinstalled-tools/common/`; the LibreOffice converter and r2 recipes are at `scripts/preinstalled-tools/libreoffice/`. Deleted the temporary `legacy-contract.mjs`, reusing the common schema directly; updated the engineering test list and the open-source export exclusions for internal scripts.
- Engineering checks added failing regressions first, then implementation. Ran `pnpm test:engineering scripts/preinstalled-tools`: 6 files, 86 tests passed. Covers the packaging gates, every architecture-exception rejection type, transitive-dependency protection for the three binary import tables and symbol aliases, original source/digests, generated files and this-packaging paths, relocation placeholders, the format distinction between Java class and Mach-O fat sharing a magic number, and the old-converter regression.
- Ran root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, all exit 0; lint has 172 pre-existing warnings, 0 errors, and the warnings added by this ticket are cleared; architecture check 0 violations. Changed-file format check, open-source terminology check and `git diff --check` passed. CLI untouched; root checks do not substitute for CLI verification.
- The real macOS arm64 resource was produced twice, both `libreoffice-26.8.1-darwin-arm64-r2.tar.gz`, size **331093482 bytes**, SHA-256 **`43fd76bcd0eb55446ce7da77aaa821ff6ed7f205a7c0f0e8ff0c27d3248815d2`**; both archives were actually re-read to compute and compare digests. Official GPG verification, app signature before and after copying, and all common gates passed; the highest minimum system requirement across 218 Mach-O files is 11.0.0, and of the 14 PE files only 10 non-runtime templates with per-file declarations use the architecture exception.
- Over a local loopback service, a real Electron `utilityProcess` ran the preinstall worker, installing through the shared initialization protocol into the Chinese-and-space path `用户 验收` (User Acceptance). After one resource request the state was `ready`, the resource-defined run check succeeded; the generated `zcode-soffice` standalone version check also succeeded, and `codesign --verify --deep --strict` passed before and after the run. `SOURCES.json` covers the official installer, the full signature fingerprint, the corresponding source archives and the fonts, and `LICENSES/` is complete.
- Evidence lives in the out-of-repo artifacts `07/` of this round: `reproducibility.json`, `installed-validation.json`, `loopback-first/result.json`, `resources/mac-first/`, `resources/mac-repeat/` and `logs/`. The initially failing regressions, real production and download logs are all kept; `validation.runtime: not-run` in the production descriptor means the install check does not run at production time, and the actual install result is recorded by the independent evidence above.

### Other Targets and Unverified Items

| Target               | Actual result this round                                                                                                             | Not yet done                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| macOS x64 26.8.1     | `UND_ERR_SOCKET` during the pinned-input download; no complete input that passed digest verification; network root cause undetermined | r2 not produced; structure and run both not-run                     |
| Linux x64 25.8.7     | r2 produced after pinned-input and official GPG verification; the highest GLIBC requirement across 263 ELF files is 2.28, and of the 14 PE files only 10 declared templates use the architecture exception; common gates passed | system shared libraries, post-install run, Chinese-space path and actual reproduction of this target all not-run |
| Windows x64 26.8.1   | actively stopped after partial input download, to hand back resource-operation execution and unblock dependent tickets; not produced | full input verification, structure and run all not-run              |
| Windows arm64 26.8.1 | download or production not started                                                                                                   | production, structure and run all not-run                           |
| Linux arm64 26.8.1   | not re-downloaded or produced this round; the original GLIBC threshold unchanged                                                     | production, structure and run all not-run; the original spec blocker is not treated as re-verified this round |

The remaining targets above go to [13](13-other-platform-verification.md) for completion. No gate was lowered, and nothing was inferred as produced from the recipe existing. Actual loading of per-platform DLL/system shared libraries, the Windows entry and Git Bash, macOS x64 emulation, full document conversion and the macro chain were not run in this ticket; the full local document chain is verified by 12. Legal confirmation, source-archive/CDN publishing and formal catalog injection are outside this ticket and were not done.

### Linux x64 Additional Evidence

- The exact matches of the first gate come from diagnostic strings in the verified input: `libEngine12.so` paths like `/home/buildslave/build/workdir/UnpackedTarball/firebird/src/jrd/evl.cpp` and `idx.cpp: 1477` source/assertion lines; `liblibreofficekitgtk.so` path `/home/buildslave/source/libo-core/libreofficekit/source/gtk/lokdocview.cxx`; `liborcus-parser-0.20.so.0` header path `/builddir/build/BUILD/gcc-12.2.1-20221121/.../libstdc++-v3/include/`.
- The three exact prefixes and the official-installer source were declared separately per the approved rules, still verifying original byte digests file by file. This evidence supports the diagnostic-path declarations; no claim is made from static scanning that the Linux runtime is independent of build paths. Also reviewed the template-reading code of pip/distlib and setuptools in pyuno, declaring exact paths, SHA-256, source and purpose by the actual x64 mismatches, without passing by directory or extension.
- Final archive `libreoffice-25.8.7-linux-x64-r2.tar.gz`: **362136001 bytes**, SHA-256 **`4650f1cb3b8f3cdaf7cfa66bce12773eb3a28f9fcdfbbd1ff2ea6be1b96ef5fc`**. The archive was re-read to verify size/digest; only structure production passed, and the target run was not executed.
- Out-of-repo `07/` evidence: `linux-x64-validation.json`, `linux-x64-upstream-paths.txt`, `linux-x64-libreofficekit-paths.txt`, `linux-x64-orcus-paths.txt`, `linux-x64-template-evidence.json`, `linux-x64-template-usage.txt`, `resources/linux-x64/`. All previously failing production logs are kept; the final success is `logs/linux-x64-templates-retry.log`.
- After the final recipe update, re-ran the affected engineering tests (86/86) and root typecheck, lint and architecture checks, all passing; format and diff checks passed. No new download or run acceptance of other targets was started.
