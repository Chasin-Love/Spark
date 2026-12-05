# 06 - Rewriting paths and re-signing at install time

Status: done

## Parent

[预装工具 (preinstalled tools)](../../preinstalled-tools/README.md)

## What to build

A resource may declare "files to rewrite at install time". After extraction, the preinstall process replaces build-machine placeholders in the files with the real install directory; on macOS the rewritten programs are re-signed, then run checks follow. This way programs fetched from conda-forge run from any user directory.

This ticket builds only the generic capability. The Python, qpdf and Poppler resources use it in later tickets. The rules are in step 6 of the spec's [安装事务 (install transaction)](../../preinstalled-tools/README.md#install-transaction).

- **Manifest field**: add optional `rewrite`, each item `{path, placeholder, mode}`, `mode` being `text` or `binary`. `path` must be a path inside the resource.
- **Rewrite timing**: after the required-file check, before moving into the version directory.
- **Rewrite rules**:
  - Placeholders become the final version directory's absolute path.
  - `binary` mode: keep the NUL-terminated string's full suffix, replace every placeholder in that segment, then pad zero bytes at the segment end to keep the original length; a trailing segment without NUL is bounded by end of file. Lengths count in UTF-8 bytes. When the version directory path is longer than the placeholder, report `unsupported` with both lengths logged.
  - `text` mode: replace directly.
- **Re-signing**: on macOS, rewritten Mach-O files are re-signed with an ad-hoc signature; unrewritten files keep their original signature.
- **Failure handling**: when rewrite or re-signing fails, handle the matching error and clean up this install.

## Acceptance criteria

- [x] The test resource includes a text file and a Mach-O program with declared rewrites. After installing into a user directory whose path has spaces and Chinese:
  - Running through the entry reads the rewritten path.
  - `codesign --verify` passes on macOS.
- [x] On an overlong path, the card shows "暂不支持当前系统。" (temporarily unsupported on this system), no record is published and no entry is written.
- [x] When rewrite is cancelled or fails midway, no half-finished product is left and already installed old versions are unaffected.
- [x] Resources without a declared `rewrite` behave unchanged.
- [x] The added or rewritten E2E candidates replay green, still pending review.

## Blocked by

- [03 — 多工具契约、串行准备与按工具删除 (multi-tool contract, serial preparation and per-tool deletion)](03-multi-tool-contract-and-queue.md)

## Verification

- Root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, plus the affected engineering tests.
- The desktop E2E candidate replays on local macOS arm64, not promoted. Rewriting on Linux and Windows is verified by [13](13-other-platform-verification.md).

## Comments

- Implementation commit: `fbaf9aacabf19327400c5bed8a9ded10c3480243` (`feat(preinstalled-tools): rewrite resource paths`). The starting HEAD was `b7df7810732`, verified as the integration branch's current commit, freshness and architecture baselines passed; spec revision `2443444cf09` was merged in before completion, merge commit `4569b2025b4`.
- The binary mode's NUL string boundary and UTF-8 byte length were pinned before maintaining pending candidates and implementing. Rewriting only touches this staging; missing files, overlong paths, re-sign failures and cancellation never change published records or old entries. Actually rewritten Mach-O files are re-signed ad-hoc; unchanged files are not re-signed.
- Required checks passed: root `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations); `pnpm --filter @spark/desktop typecheck:e2e` and the rewrite candidate fixture check. No CLI product or test code changed, so the CLI standalone check does not apply.
- Engineering: `pnpm test:engineering scripts/preinstalled-tools/catalog.test.ts packages/desktop/test/preinstalledToolsFaultServer.test.ts packages/desktop/test/tsupChunkIsolation.test.ts`, 31 items passed. The rewrite schema failed with unknown-key first, then passed; fixture same-report-dir isolation failed with EEXIST first, then passed; the real HTTP release barrier first failed for missing pending behavior, then passed after implementation.
- Desktop: macOS arm64, App 3.16.3, `conversation-session-preinstalled-tools-rewrite.test.ts` replayed green, run `desktop-e2e-20261029081204150-p49787-fd19b828f361c709`, 1/1. The isolated HOME contains Chinese and spaces; the pinned entry actually ran the relocated native program; text, repeated prefixes in one NUL segment, full-path suffixes, NUL-less trailing segments and total binary length all have assertions. Rewritten and unrewritten programs both passed `codesign --verify --strict`, and the unrewritten program's SHA-256 is unchanged.
- Re-run prerequisites: at the repo root set `SPARK_E2E_MANUAL_REVIEW=1` and `SPARK_E2E_HOME_DIR="$PWD/packages/desktop/.e2e-home-中文 空格"`; set `E2E_PROVIDER_REPLAY_FIXTURE_PATH` to `packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-preinstalled-tools-rewrite.json`, then run the rewrite candidate under pending through the standard desktop E2E entry. The fixture builds test programs with local clang and codesign, downloading no real tools.
- Failure/cancellation evidence: the overlong path prompted "暂不支持当前系统", the log recorded installationBytes=195, placeholderBytes=6; a missing rewrite file and real codesign rejecting FinderInfo both surfaced as extraction failure. After the HTTP barrier released, FinderInfo or cancellation was injected only after the first text was observed rewritten; after failure and cancellation, staging was empty, the target version unpublished, old records consistent and the old qpdf entry still executable. Success, overlong and cancellation screenshots were reviewed, error copy readable.
- The first candidate `desktop-e2e-20261029080144079-p34099-b6efa7ec6023ab8f` failed, full record kept: the fake-corrupted Mach-O was successfully signed by codesign as a generic file, not triggering the expected fault. Switching to FinderInfo attribute injection on a real Mach-O, re-running succeeded after a measured codesign exit=1; not counted as a first pass. The first typecheck failed because the fresh worktree had not yet built CUA dist, passing after `pnpm build:cua`; the first offline dependency install hit the known hoisted esbuild rename ENOENT, no lockfile change, existing tools still executable.
- Not verified: Linux/Windows native rewriting and signing-related platform behavior (13); the real-resource effect of Python, qpdf and Poppler (09-12). This ticket only verifies the generic install chain with a small native fixture; the candidate stays pending, not promoted. Original success/failure batches, run logs and check logs are saved in this task's dedicated artifacts 06 directory; the desktop/resource exclusive hold is released.
