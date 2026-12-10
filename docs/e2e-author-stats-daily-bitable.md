# Daily E2E author stats Feishu reporting

## Goal and methodology

This feature writes daily author-attribution stats for desktop E2E into a Feishu Bitable, so the team can view daily snapshots and trends. The stat sources are fixed as:

```bash
node .agents/skills/e2e-author-stats/scripts/count-e2e-authors.mjs --json
```

The default scope is `all`: tracked `packages/desktop/test/e2e/**/*.test.ts`, including
`conversation-session/manual-review/pending`. Every `it(...)` / `test(...)` declaration counts as one case,
including `.skip`; the author is the Git author who first added the spec file, not the one who last modified the case.

Set `E2E_AUTHOR_STATS_SCOPE=formal` to count only formal desktop E2E. Stats must run in a worktree with full Git
history; a shallow clone breaks first-added-author attribution.

## Feishu table structure

The script creates or reuses an `E2E 作者统计` (E2E author stats) data table in the Base pointed to by `LARK_E2E_BITABLE_TOKEN`. Fields:

| Field | Type | Meaning |
| --- | --- | --- |
| Stats key | Text | `stats date/scope/author`, for idempotent updates |
| Stats date | Text | `Asia/Shanghai` date |
| Scope | Text | `all` or `formal` |
| Author | Text | Git author name |
| Case count | Number | cases attributed to the author |
| Total cases | Number | total cases in the current scope |
| Runnable cases | Number | non-skipped cases |
| Skipped cases | Number | skipped cases |
| Spec file count | Number | spec files included in the stats |
| Commit SHA | Text | Git commit used for the stats |
| Attribution methodology | Text | attribution note returned by the stats script |

Each author occupies one row per day. Re-running with the same `stats date + scope + author` updates the existing row instead of producing duplicate snapshots.

## Configuration and execution

The script is `scripts/ci/push-e2e-author-stats-to-bitable.mjs` and needs these environment variables:

```text
LARK_E2E_APP_ID
LARK_E2E_APP_SECRET
LARK_E2E_BITABLE_TOKEN
```

`LARK_E2E_AUTHOR_STATS_TABLE_ID` is optional; when absent the script looks up the table by name and creates it if missing. Do not reuse
`LARK_E2E_TABLE_ID`: it belongs to the run-results metrics table, not the author stats table.

The Feishu app must have document-management permission on the target Base, plus Bitable read, write, table-create, and field-create permissions. Secrets may only live in
the system keychain or CI Secrets; never commit them to the repo, docs, or an automated task prompt.

Local verification does not write to Feishu:

```bash
E2E_AUTHOR_STATS_DRY_RUN=1 node scripts/ci/push-e2e-author-stats-to-bitable.mjs
```

A formal run auto-creates the table, backfills missing fields, and batch-creates or updates the day's author rows.

## Local scheduled task

The local Agent scheduled task reads the three variables above from the macOS Keychain, then runs the reporting script. The task itself contains no secrets; the daily
task should only run the report, never modify code or create commits. It defaults to a morning run time in `Asia/Shanghai`; changing the frequency or
disabling the task should go through the scheduling UI of the Agent in use.

If the task fails, check first: whether the Feishu app has been added as a document app on the Base, whether app permissions are published, whether the Keychain entries
exist, and whether the runtime can resolve `open.feishu.cn`.
