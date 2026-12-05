# 09 — Official Package Converter Tool and macOS arm64 Resource Package

Status: done

## Parent

[01 — Desktop Document Tool Preinstall: LibreOffice](01-libreoffice-preinstall.md)

## What to build

Build an engineering tool that converts the LibreOffice official installer into a resource package that meets the 02 contract; first produce the macOS arm64 resource package and verify it thoroughly on this machine.

- Tool flow (spec "Resource production, release and local install"): download or read the specified version of the official package → verify the official GPG signature →
  extract the `.app` from the dmg → add the bundled Chinese fonts (placed in this LibreOffice's own font directory), license notes and the official source-code access method →
  pack into a unified archive → output a manifest entry (size, SHA-256, entry point, required files, run check).
- Do not compile on our own and do not modify official binaries. The tool's structure should make it easy for 10 to add other platforms.
- Select the bundled Chinese fonts, at least one sans-serif and one serif, and confirm the font licenses allow bundled distribution.
- Newly added internal release scripts go into the export exclusion list per the open-source constraints.

## Acceptance criteria

- [x] Running the tool repeatedly on the same official package produces the same archive and manifest entry.
- [x] The resource package passes the 02 contract's runtime validation; an official package with a mismatched signature is rejected.
- [x] After extraction into a non-admin user directory on this machine it runs directly with no Gatekeeper or other system popups; the `.app` signature is valid, and symlinks and executable permissions are intact.
- [x] Word and PPT to PDF complete with an independent profile: when the Chinese font a document specifies exists on the system, the system font is used; when it does not, the bundled Chinese font is used, with no missing-glyph boxes.
- [x] Font names, sources and licenses, and LibreOffice's license notes, are all recorded in the resource package and spec 01.

## Blocked by

- [02 — Install Contract and Agent Environment Injection](02-install-contract-and-agent-env.md)

## Verification

All done on this machine's macOS arm64.

- Add engineering regression tests first, then change the implementation. Tests cover: signature verification, required files, symlink and permission preservation, manifest fields, and reproducible output.
  Run with `pnpm test:engineering <file>`.
- Real run: in a local temp directory, extract the resource package as an ordinary user, run Word, PPT and Chinese-sample conversions with an independent profile, and save artifact screenshots as visual evidence.
- Verify the `.app` signature with `codesign`; confirm no system popups on first run.
- Run `node opensource/tools/mr-reminder.mjs` to check the open-source export reminders.

## Comments

### 2026-10-28 — Regression Constraints for Key Checks

- Engineering regression must check GPG's isolated keyring, pinned public-key import and the "signature file, installer" argument order; a failed signature command must not produce an archive.
- macOS must run strict codesign verification before and after copying, and read the entry architecture with lipo's real arguments; any signature failure or architecture mismatch rejects the release.
- Use isolated-copy mutation to verify these regressions reject implementations that delete the signature check, swap GPG inputs, or corrupt lipo arguments; this does not replace real official-package signature verification.

### 2026-10-28 — Shared Contract Delivered First

- Update spec 01 first: the conversion stage produces strict metadata without URLs; once the publisher provides URLs, the full runtime manifest is generated, avoiding fabricated CDN addresses that are not deployed.
- The archive identity file is unified as `zcode-tool-resource.json`, sharing the strict schema with 03; before running it must match tool, resource version, OS and architecture.
- This stage only delivers the shared schema, the release adapter and engineering regressions; it does not mean the official resource package has passed GPG, signature, Gatekeeper or document-effect acceptance.
- Root typecheck, lint (172 pre-existing warnings, 0 errors), architecture (0 violations) and release engineering tests 2/2 pass; frozen-dependency install passes.
- The official macOS arm64 26.8.1 installer and the two pinned-version Chinese fonts have been downloaded with actual digests recorded; the installer digest matches the officially published value. GPG and software-install permission are still to be confirmed, so the official program was not executed.

### 2026-10-28 — Archive Identity Required Item

- The shared artifact and runtime manifest now force `zcode-tool-resource.json` as a required file, preventing startup reuse from checking only the entry point and missing the identity file.
- Root and CLI typecheck/lint and architecture checks pass; release engineering tests 2/2, and affected CLI install-contract and Bash snapshot tests 16/16 pass. The new worktree built CLI dependencies before running CLI tests; the initial environment error of a missing `@spark/contracts` build artifact has been ruled out.
- The original shared-contract commit is `f7dbeb5c2de`; this supplement does not mean real-resource acceptance is complete.

### 2026-10-28 — Local Implementation Done, Real-Resource Verification Blocked

- Committed shared prerequisite contracts: `f7dbeb5c2de`, `037bf23dc61`. The converter, production recipe, streaming archive, release CLI and new engineering regressions stay as uncommitted work; this ticket remains `in-progress`.
- The local implementation executes as "digest and GPG → read-only DMG → original signature/architecture/required files → independent font resource view → deterministic archive → unpublished descriptor". There is no switch to skip signatures, no fabricated CDN address, and no overwriting of existing artifacts.
- Executed: root typecheck, lint (172 pre-existing warnings, 0 errors), architecture (0 violations), frozen-dependency install, changed-file format and diff checks; production/release engineering tests 9/9. Standalone script lint is 0 warnings, 0 errors. The shared-contract supplement's CLI typecheck/lint and install-contract/Bash snapshot tests 16/16 passed.
- Engineering tests use controlled command boundaries and small files, verifying wrong-fingerprint/wrong-digest/missing-file rejection, long relative links and executable permissions, archive repeat consistency, no overwrite of existing artifacts and explicit-URL release. They do not prove real GPG or the official program can run.
- Actual inputs: the official macOS arm64 26.8.1 DMG has been downloaded (298845477 bytes, SHA-256 `ca074e0b13571efb30a31fc531c5f95e997030637325e5d5de92d67aefdf0dfc`), with the matching signature, public key and the two pinned-version fonts and licenses. The recipe keeps the actual source-file digests; there is no post-conversion archive digest to deliver yet.
- The real production command stopped at `spawn gpg ENOENT`; the official program was not yet mounted or executed; software-install authorization is still to be confirmed. GnuPG, LibreOffice and other system software were not installed.
- Not verified: real signature and wrong-signature rejection, repeated official-package output, real `.app` signature and Gatekeeper, Word/PPT conversion, Chinese font substitution, actual non-admin run. DOCX/PPTX inputs with Chinese and space-containing paths are prepared, but no PDF was generated or inspected, so visual acceptance is not claimed.
- Local evidence is kept in the `09-*` logs and `evidence-ticket09` in the coordination directory; no desktop E2E was added or run. The open-source reminder only hit existing coverage-doc items, and the new internal production scripts were added to the export exclusions.

### 2026-10-28 — macOS arm64 Real Resource and Acceptance

- All six 26.8.1 official inputs passed GPG with the pinned full fingerprint; native GPG rejects both a wrong signature and a wrong pinned fingerprint. The first production conversion reproduced the macOS temp path exceeding the GPG socket limit; the independent keyring moved to a temp root, the engineering red-green and real conversion pass, with no signature skipped.
- The macOS arm64 archive is 330995379 bytes, SHA-256 `ee7e0a35855da07aa759fb5d587b84de1856d3de977b40b7173d783580b3db5c`. Two full production conversions give byte-identical archives and artifact descriptors; the original `.app` signature, in-package relative links, permissions, actual service unpacking and required-file/identity checks pass.
- 26.8.1.1 actually ran as an ordinary user with Chinese and space-containing paths. Word/PPT, system fonts versus bundled fonts, formulas and GUI concurrency evidence are in 07; Gatekeeper returned accepted / Notarized Developer ID with no blocking popup. The signature stayed valid before and after invocation, and the test copy of this task that was rewritten during diagnosis was restored.
- The fonts are still the pinned Noto Sans CJK SC and Noto Serif CJK SC, with the full OFL, LibreOffice license and sources kept in the package. The resource descriptor stays unpublished; the CDN is provided by the publisher.
- The Linux x64 compliance candidate separately picks 25.8.7, based only on GLIBC 2.28 structural evidence, without changing this ticket's macOS version or minimum-system-version basis. The final commit and main integration checks are to be recorded in the integration phase.

### 2026-10-28 — Final Local Acceptance Close-Out

- macOS arm64's repeated production, actual service unpacking/identity check, ordinary-user run, Word/PPT Chinese fonts and signature acceptance are done; Status becomes done. The archive stays unpublished; real CDN deployment belongs to 11. The 09/10 tool modules reference each other and are committed together with the main integration, not split by ticket number into files that cannot run independently.

### 2026-10-28 — Final Commit Record

- Final integration commit: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`, containing the interdependent 09/10 converter and platform modules. Final production and related engineering checks 87/87 pass (31 of them production); root typecheck, lint, architecture, format and diff checks pass. Other-platform runs and the CDN do not count toward this ticket's acceptance.

### 2026-10-28 — 26.2.x Candidate Measurement

- Per the confirmed decision, official 26.2.6 was verified first. On macOS arm64 the actual program is 26.2.6.3, `LSMinimumSystemVersion` is 11.0.0; pinned-fingerprint GPG, original signature, post-conversion codesign and Gatekeeper all pass.
- Actual macros, formula cache (SUM=5), error scan (#DIV/0!), bundled missing-font substitution and compatibility with the existing headless system program pass. The system PingFang regression did not pass stably: once the PDF text order differed from expectation; in an independent same-input comparison 26.2.6 used STSongti-TC while 26.8.1 kept PingFangSC. Chinese is visible on the page, but it does not meet the acceptance requirement of keeping the specified system font; it is not claimed as a confirmed third-party root cause.
- This round keeps the existing managed macOS 26.8.1 resource. 26.2.6 can still serve as the user's system version; the real App verified using system 26.2.6.3 first, then switching the original session to 26.8.1 once managed is ready.
- The candidate artifact is only for local acceptance and was not published to the CDN: `libreoffice-26.2.6-darwin-arm64-r1`, size `329112912` bytes, SHA-256 `a339b89bf00e7656240fe24d0720c46e96a40d2d0c4b1df742ff4f568daa6a5a`. The real-run evidence is identified as `libreoffice-followup-20261028`; existing resource identities were not changed and system validation was not lowered.
