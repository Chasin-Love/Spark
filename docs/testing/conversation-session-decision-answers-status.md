# Conversation Session Decision Answers Status

Goal: check whether the product answer draft is ready to write back. Here "ready" only means the answers draft is filled in, not that catalog/coverage writeback is complete.

Generation command:

```bash
node scripts/audit-conversation-session-case-coverage.mjs --check --answers-status-md
```

## Current status

| Metric | Current value |
| --- | ---: |
| Expected questions | 36 |
| Draft rows | 36 |
| Answered questions | 0 |
| Pending placeholders | 36 |
| Missing question rows | 0 |
| Unknown questions | 0 |
| Duplicate questions | 0 |
| Ready-to-backfill cases | 0 |
| Placeholder-only cases | 36 |
| Partial cases | 0 |
| Missing cases | 0 |

## Case Status

| Case | Status | Answered | Pending placeholder | Missing |
| --- | --- | ---: | ---: | ---: |
| N01 | placeholder-only | 0/1 | 1 | 0 |
| N02 | placeholder-only | 0/1 | 1 | 0 |
| N03 | placeholder-only | 0/1 | 1 | 0 |
| N04 | placeholder-only | 0/1 | 1 | 0 |
| N06 | placeholder-only | 0/1 | 1 | 0 |
| N07 | placeholder-only | 0/1 | 1 | 0 |
| N08 | placeholder-only | 0/1 | 1 | 0 |
| N09 | placeholder-only | 0/1 | 1 | 0 |
| S01 | placeholder-only | 0/1 | 1 | 0 |
| S02 | placeholder-only | 0/1 | 1 | 0 |
| S03 | placeholder-only | 0/1 | 1 | 0 |
| S04 | placeholder-only | 0/1 | 1 | 0 |
| S05 | placeholder-only | 0/1 | 1 | 0 |
| S06 | placeholder-only | 0/1 | 1 | 0 |
| S07 | placeholder-only | 0/1 | 1 | 0 |
| D01 | placeholder-only | 0/1 | 1 | 0 |
| D02 | placeholder-only | 0/1 | 1 | 0 |
| D03 | placeholder-only | 0/1 | 1 | 0 |
| D04 | placeholder-only | 0/1 | 1 | 0 |
| D05 | placeholder-only | 0/1 | 1 | 0 |
| L01 | placeholder-only | 0/1 | 1 | 0 |
| L02 | placeholder-only | 0/1 | 1 | 0 |
| L03 | placeholder-only | 0/1 | 1 | 0 |
| L04 | placeholder-only | 0/1 | 1 | 0 |
| L05 | placeholder-only | 0/1 | 1 | 0 |
| L06 | placeholder-only | 0/1 | 1 | 0 |
| L07 | placeholder-only | 0/1 | 1 | 0 |
| L08 | placeholder-only | 0/1 | 1 | 0 |
| W01 | placeholder-only | 0/1 | 1 | 0 |
| W02 | placeholder-only | 0/1 | 1 | 0 |
| W03 | placeholder-only | 0/1 | 1 | 0 |
| W04 | placeholder-only | 0/1 | 1 | 0 |
| W05 | placeholder-only | 0/1 | 1 | 0 |
| X01 | placeholder-only | 0/1 | 1 | 0 |
| X02 | placeholder-only | 0/1 | 1 | 0 |
| X03 | placeholder-only | 0/1 | 1 | 0 |
