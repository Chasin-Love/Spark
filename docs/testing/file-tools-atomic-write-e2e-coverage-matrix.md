# File Tools Atomic Write E2E Coverage Matrix

## Scope

This matrix covers the real filesystem path from the CLI file tools to `NodeFileSystemAdapter.writeTextFile`, aiming to prevent `Write` / `Edit` from losing the executable bit when modifying an existing executable script.

This matrix has two layers: `FT-AW-01` to `FT-AW-03` are deterministic regressions at the CLI/adapter layer and do not enter the conversation-session `manual-review/pending` flow; `FT-AW-04` is a conversation-session replay candidate pending manual review and re-promotion, using a case-local DeepSeek fixture and case manifest to verify permission behavior in a real desktop session, but it is not part of the default quality gate.

Implementation baseline: `NodeFileSystemAdapter`'s default `atomic: true` write uses an `O_NOFOLLOW` temp file, copies the original file permissions, syncs, then renames; if the atomic path fails, it cleans up the temp and falls back to an `O_TRUNC` non-atomic write of the target file. This fallback can truncate an existing target under abnormal disk errors; this permission regression round provisionally accepts that behavior and adds no extra backstop or fault-injection hook to the implementation.

This matrix only covers permission preservation and symlink rejection; it does not cover `SPARK_E2E_FS_FAULTS`, atomic temp/rename failure recovery or disk-full semantics. Related storage failures still belong to the `D02` product semantics confirmation.

## Case Index

| ID | Status | Spec / harness | Setup | Action | Assertion |
| --- | --- | --- | --- | --- | --- |
| FT-AW-01 | covered | `apps/spark-cli/e2e/file-tools-atomic-write/run.mjs` / `write-preserves-executable-mode` | POSIX temp workspace; existing `0755` `write.sh`; read state prepared for `Write` | call built dist `writeToolEntry.handler` to overwrite file content | file content updated; mode still `0755` |
| FT-AW-02 | covered | `apps/spark-cli/e2e/file-tools-atomic-write/run.mjs` / `edit-preserves-executable-mode` | POSIX temp workspace; existing `0755` `edit.sh` | call built dist `editToolEntry.handler` to replace text | file content updated; mode still `0755` |
| FT-AW-03 | covered | `apps/spark-cli/e2e/file-tools-atomic-write/run.mjs` / `write-rejects-symlink-target` | POSIX temp workspace; `link.sh` points to `target.sh` | call built dist `writeToolEntry.handler` to write through the symlink path | throws `Refusing to write through symlink: ...`; the real target content is not rewritten |
| FT-AW-04 | partial | `packages/desktop/test/e2e/conversation-session/tools/conversation-session-file-tools-atomic-write.test.ts` / `Write 和 Edit 修改可执行脚本后应保留 POSIX 执行位` | Electron/WDIO default workspace; two existing `0755` scripts; case-local provider replay pins `Read -> Write -> Read -> Edit` | send the prompt through the UI, the real conversation runtime executes the `Write` and `Edit` tool handlers | the candidate spec already has UI, content and mode assertions; it must be manually reviewed against current V4 behavior and promoted before counting toward the default E2E gate |

## Run commands

From the repo root:

```bash
pnpm --filter @spark/contracts build
pnpm --filter @spark/shared-types build
pnpm --filter @spark/adapters build
pnpm --filter @spark/core build
node apps/spark-cli/e2e/file-tools-atomic-write/run.mjs
```

`run.mjs` returns skipped on Windows, because Windows has no mode semantics equal to POSIX `0755`.

Window-level replay E2E:

```bash
pnpm --filter @spark/desktop e2e:fixture:check -- --spec ./test/e2e/conversation-session/tools/conversation-session-file-tools-atomic-write.test.ts
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-file-tools-atomic-write.json \
  pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/tools/conversation-session-file-tools-atomic-write.test.ts'
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/tools/conversation-session-file-tools-atomic-write.test.ts'
```

If `FT-AW-04` is later to be included in the `conversation-session-verified` Docker suite, then run container admission:

```bash
E2E_SPEC=./test/e2e/conversation-session/tools/conversation-session-file-tools-atomic-write.test.ts pnpm run test:e2e:container
pnpm --filter @spark/desktop e2e:docker:admit -- --spec ./test/e2e/conversation-session/tools/conversation-session-file-tools-atomic-write.test.ts --verified --artifact packages/desktop/.e2e-artifacts/<run-id> --apply
pnpm run test:e2e:container:conversation
```

## Lifecycle Decision

- `manual-review/pending`: `FT-AW-04` currently lives in this directory and can only serve as candidate evidence. Although its semantics come from a confirmed filesystem bugfix, it still needs a review against the current V4 replay before promotion.
- `fixtures/upstream` / `fixtures/cases`: not used by `FT-AW-01` to `FT-AW-03`; `FT-AW-04` must use the case-local provider fixture and case manifest, pinning the `Read -> Write -> Read -> Edit` tool call contract.
- `e2e:fixture:check`: mandatory for `FT-AW-04`, proving the fixture, manifest, spec marker and request contract are consistent.
- `e2e:promote`: after manually confirming the current V4 UI / network / snapshot assertions are stable, use this flow to promote `FT-AW-04` back into the default conversation-session directory and sync this matrix's status.
- Docker admission: only used when `FT-AW-04` needs to enter the `conversation-session-verified` container suite; before entering it must first pass the single-spec `replay-isolated`, then use `e2e:docker:admit` to sync the Docker preset and admission docs.
- `pnpm --filter @spark/desktop typecheck:e2e`: kept as the lifecycle closing gate, preventing the E2E type environment from being broken by this test infrastructure change.
