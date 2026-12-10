# 10 — Other-platform resource package production (structure checks)

Status: in-progress

## Parent

[01 — 桌面文档工具预装：LibreOffice (desktop document tool preinstall: LibreOffice)](01-libreoffice-preinstall.md)

## What to build

Extend 09's conversion tool to produce the remaining five targets' resource packages and manifest entries, leaving actual run verification to later human or independent tasks.
This ticket only does structure checks and does not run on the target platforms (spec decision 15).

- macOS x64: same as arm64, extract the `.app` from the dmg.
- Windows x64, arm64: unpack the program directory from the official MSI, ship the VC++ runtime with the package, and record the runtime's source and license in the package.
- Linux x64, arm64: unpack the program directory from the official deb package.
- Every package adds the bundled CJK fonts, license notes, and the official source retrieval method, and outputs a manifest entry.

## Acceptance criteria

- [ ] All five resource packages are reproducibly produced by the tool and pass the 02 contract's runtime validation.
- [ ] Structure checks pass: required files complete; Windows packages include the VC++ runtime; archive format, size, and SHA-256 are all recorded.
- [ ] Each package's "not run-verified on the target platform" status is written in the manifest notes and 12's checklist, never as verified.

## Blocked by

- [09 — 官方包转换工具与 macOS arm64 资源包 (official package conversion tool and macOS arm64 resource package)](09-converter-tool-and-macos-arm64-package.md)

## Verification

Done on the local macOS arm64 machine, not run on the target platforms.

- Add engineering regression tests before changing the implementation: cover MSI unpacking, deb unpacking, runtime completeness, required files, and manifest fields. Run with `pnpm test:engineering <file>`.
- Run contract validation and structure checks on each of the five products locally, recording the results.
- This ticket does not block 11. Actual run verification is in 12.

## Comments

### 2026-10-28 — local tooling done, real package acceptance blocked

- This ticket stays `in-progress` with no new commit. The merged `23cd234c639` is the final baseline carrying 09's pending tool foundation; 09's independently committed shared prerequisites are `f7dbeb5c2de` and `037bf23dc61`.
- Local conversion paths are done: macOS x64 reuses the fully signed app and private font view; Windows picks original VC++ DLLs from MSI merge modules by PE architecture, forming an app-local runtime and keeping source, actual digests, and licenses; Linux uses libarchive to extract only the deb data without running install scripts, and checks ELF64 and GNU version-needs against the glibc 2.28 cap. No other platform's program was executed.
- Spec 01 was updated before implementation: it clearly adds the runtime's bounded inputs and the boundary between structure checks and run acceptance; all generated descriptions keep `runtime: not-run`. 12 only adds input inventory and not-run status, stays `ready-for-human`, and its verification task was not executed.
- Two reproducible defects in 09's source download were also fixed: responses exceeding the recipe byte count abort before writing to disk, preventing infinite responses from filling the disk; same-name concurrent downloads became non-overwriting atomic source-cache publishes, where existing content must match this recipe. Engineering regressions were each observed failing first, then verified fixed; no generic download queue was added.
- Final checks passed: root `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations); the packaging tool's standalone lint had 0 warnings, 0 errors; change formatting, diff, and competitor-word checks passed. CLI source was untouched, so the full CLI checks were not rerun. The open-source reminder only hit the existing coverage doc and package scripts; the internal packaging directory is wholly excluded.
- Engineering fixture verification: 24 passed. Covers the five targets' conversion branches, GNU ar/deb data extraction, native and wrong PE/ELF architectures, plain/delay-load VC++ imports, missing runtime / missing license, supplementary resources not overwriting originals, relative links, the glibc cap, identical repeat archives, download over-limit, and concurrent-input protection. GPG, MSI, and DMG external commands use controlled boundaries; real signatures or actual platform runs cannot be claimed from this.
- Official inputs: the other five 26.8.1 installers and signature files are all downloaded; installer sizes and SHA-256 match official metadata, and the pinned recipes keep these values. All five real conversions stopped at `spawn gpg ENOENT` without mounting or extracting the official installers; no converted archive sizes or digests are deliverable yet.
- Blockers: GnuPG install permission is still unconfirmed; Windows `msiextract` is also uninstalled and unauthorized. No real GPG verification, five official package production / repeat comparison, real PE/ELF/runtime/glibc structure checks, or any target-platform run was executed. Nothing was pushed, no MR created, and no desktop E2E was run.
- Evidence is kept in the local coordination directory: `10-downloaded-inputs.json`, `10-real-attempts.json`, `10-local-tests-final.log`, and the per-item red/green regression logs. The complete 09+10 pending patch is saved separately, keeping the worktree for the needed verification; unfinished items are not written as passing.

### 2026-10-28 — real conversion and pinned selections

- All six 26.8.1 official inputs were actually GPG-verified. macOS x64 was really produced with signature and links checked, without running the target program. The real Windows msiextract took about 141 seconds, over the original generic two-minute cap; a separate ten-minute execution cap with red/green regression is now used, and timeout is still a failure.
- CRTs of different architectures in an MSI overwrite the same target filename. Now the same verified CAB is read by unique File/Media IDs, honoring the Component's explicit ARM64 condition, then the actual PE is checked; architecture is never guessed from directory names. macOS libarchive's selective unpacking once produced wrong bytes, so after independent comparison with gcab it switched to gcab, keeping the plain/delay-load import, architecture, license, and integrity gates.
- Both 26.8.1 Linux packages require GLIBC 2.34, confirmed by independent GNU version-needs, concrete ELFs, offsets, and raw bytes of the production parse. A bounded probe checked only the official 25.8.7: the maximum across all 263 x64 ELFs is 2.28, so the pinned x64 recipe changed to 25.8.7; the arm64 entry and Python still require 2.34, so the history search stopped and the blocker stays.
- This ticket stays in-progress: Linux arm64 has no compliant product, so the ticket cannot be closed on the other targets' output. Final products and repeatability inventory are attached with this round's evidence; all non-local target runs are not-run, and 12 stays ready-for-human.

The non-local archives produced this round are below, none published and no target program run. Real service unpacking, required-file, and identity checks passed; Windows additionally passed entry/CRT architecture, import dependency, source, and license checks, and Linux x64's maximum GLIBC is 2.28.

| Target        | Version | Archive bytes | SHA-256                                                            |
| ------------- | ------ | ---------: | ------------------------------------------------------------------ |
| macOS x64     | 26.8.1 |  340090151 | `bf7c54ed22e7d76d4c32c039f0b4e96878c7f87ae6e3bb91058aa545738cc44a` |
| Windows x64   | 26.8.1 |  553961488 | `82b7bf46f7f4e6398848ee515d1fcb5d86036a8d442acda6357bb5141883f373` |
| Windows arm64 | 26.8.1 |  542125206 | `8b8217936bf9435ed5f82dbb13f678b0ec72f7381ea8491ef5244fe40e792036` |
| Linux x64     | 25.8.7 |  362040180 | `66a55af5fc0e1ccb4515e75c69cbfee1fa005791ffdf3ae9214dedf0fbf06e74` |

- The four packages above plus 09's macOS arm64 package each completed two full production conversions; archive SHA-256s are byte-identical to the artifact descriptions. All packages passed real service unpacking, required-file, and identity verification; no non-local target program was executed.
- Final packaging engineering 31/31, root typecheck, lint (172 pre-existing warnings, 0 errors), architecture (0 violations), formatting, and diff checks all passed. The open-source word check found nothing, and export reminders only hit the existing two. No child commit was added; the increment goes to the main integration for a unified commit; nothing pushed or published.

### 2026-10-28 — final commit record

- The verified tool and the four other targets' implementation are committed: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`; the whole ticket is not done. The four packages macOS x64, Windows x64/arm64, and Linux x64 each converted identically twice, with structure, service unpacking, and identity checks passing; Linux arm64 is still blocked by the GLIBC 2.28 threshold. No non-local platform run has been executed, and Status stays in-progress.

### 2026-10-28 — 26.2.x Linux candidate check

- The official 26.2.6 Linux x64 and arm64 installers both completed pinned-fingerprint GPG verification and were actually fed to the existing conversion tool to read ELFs; both require GLIBC 2.34, above 2.28, so downstream packaging rejects them per the contract.
- 26.2.x does not lift the Linux compatibility threshold. The existing 25.8.7 recipe stays for x64; arm64 still has no compliant product. This round ran no Linux LibreOffice and lowered no threshold.

### 2026-10-29 — handed to new tickets

- The remaining work moves to the new preinstall-tool-generalization tickets: reproduction under the new packaging rules is owned by [07](../preinstalled-tools/07-packaging-common-and-libreoffice.md); Linux arm64 and other platforms' production and verification are owned by [13](../preinstalled-tools/13-other-platform-verification.md). This ticket's status is unchanged.
